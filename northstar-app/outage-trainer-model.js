/* Balanced, positive-sequence steady-state solver for the copied NorthStar model.
   Voltages are line-to-line RMS; P and Q are total three-phase quantities.
   Common MVA and local kV bases include the fixed nominal transformer ratios. */
const engine = (() => {
  'use strict';
  const contact = d => ['breaker','isolator','circuit_switcher'].includes(d.type);
  const passive = d => ['line','transformer_2w'].includes(d.type);
  const add=([a,b],[c,d])=>[a+c,b+d], sub=([a,b],[c,d])=>[a-c,b-d];
  const mul=([a,b],[c,d])=>[a*c-b*d,a*d+b*c], conj=([a,b])=>[a,-b];
  const scale=([a,b],k)=>[a*k,b*k], abs=z=>Math.hypot(...z);
  function div([a,b],[c,d]) {
    const k=c*c+d*d;
    if(k<1e-20) throw Error('Singular electrical network');
    return [(a*c+b*d)/k,(b*c-a*d)/k];
  }
  // Partial-pivot LU. Reuse the factorization across constant-power iterations.
  function factor(matrix) {
    const pivots=[];
    for(let k=0;k<matrix.length;k++){
      let p=k;
      for(let i=k+1;i<matrix.length;i++) if(abs(matrix[i][k])>abs(matrix[p][k])) p=i;
      [matrix[k],matrix[p]]=[matrix[p],matrix[k]]; pivots.push(p);
      for(let i=k+1;i<matrix.length;i++){
        const f=div(matrix[i][k],matrix[k][k]); matrix[i][k]=f;
        for(let j=k+1;j<matrix.length;j++)matrix[i][j]=sub(matrix[i][j],mul(f,matrix[k][j]));
      }
    }
    return rhs=>{
      const x=rhs.slice();
      pivots.forEach((p,k)=>{[x[k],x[p]]=[x[p],x[k]];});
      for(let i=0;i<x.length;i++) for(let j=0;j<i;j++)x[i]=sub(x[i],mul(matrix[i][j],x[j]));
      for(let i=x.length-1;i>=0;i--){
        for(let j=i+1;j<x.length;j++)x[i]=sub(x[i],mul(matrix[i][j],x[j]));
        x[i]=div(x[i],matrix[i][i]);
      }
      return x;
    };
  }
  function initial(model) {
    const s={closed:{},lines:{},kv:{},load:{},generation:{},tripped:{}};
    for(const n of model.nodes)s.load[n.nodeId]=[0,0];
    for(const d of model.equipment){
      const id=d.equipmentId,p=d.parameters, n=d.terminals[0]?.nodeId;
      if(contact(d))s.closed[id]=d.initialState.position==='closed';
      if(passive(d))s.lines[id]=[p.rPu||0,p.xPu];
      if(d.type==='grid_source')s.kv[id]=p.nominalKVLL;
      if(d.type==='generator'){
        s.kv[id]=model.nodes.find(x=>x.nodeId===n).nominalKVLL;
        s.generation[id]=[d.initialState.requestedMW??0,d.initialState.requestedMvar??0];
      }
      if(d.type==='load')s.load[n]=add(s.load[n],[p.activeMW,p.reactiveMvar]);
    }
    return s;
  }
  const causes={
    breaker:'Unit breaker opened',bus:'Station bus disconnected',
    unloaded:'Grid feed lost without active island demand',
    capacity:'Unit MW, Mvar or MVA limit exceeded',reverse:'Reverse power',
    frequency:'Island frequency outside training limits',voltage:'Island voltage outside training limits',
    collapse:'Island voltage solution failed'
  };
  const eps=1e-6;
  // Return the settled breaker positions with the meters. Never mutate a saved
  // setup or undo snapshot. Every protection pass removes at least one source.
  function solve(model,input,previous=input) {
    const s={...input,closed:{...input.closed},tripped:{...input.tripped}};
    const units=model.equipment.filter(d=>d.type==='generator');
    for(const {equipmentId:id,parameters:{breaker}} of units){
      if(s.closed[breaker])delete s.tripped[id];
      else if(previous.closed[breaker])s.tripped[id]='breaker';
    }
    for(;;){
      const result=flow(model,s);
      if(!result.trip)return {...result,electrical:s};
      for(const {id,p} of result.trip){
        s.closed[p.breaker]=false;
        s.tripped[id]=result.cause;
      }
    }
  }
  function flow(model,s) {
    const base=model.assumptions.baseMVA;
    const nominalHz=model.assumptions.frequencyHz??60;
    const nominal=Object.fromEntries(model.nodes.map(n=>[n.nodeId,n.nominalKVLL]));
    const ids=Object.keys(nominal), parent=new Map(ids.map(n=>[n,n]));
    function group(n){while(parent.get(n)!==n)n=parent.get(n);return n;}
    const switches=[], lines=[],sources=[];
    for(const d of model.equipment){
      const id=d.equipmentId,[a,b]=d.terminals.map(t=>t.nodeId);
      if(contact(d)&&s.closed[id]){
        if(nominal[a]!==nominal[b])throw Error('Incompatible switch terminal voltages');
        parent.set(group(a),group(b));switches.push({id,a,b});
      }
      if(passive(d))lines.push({id,a,b,y:div([1,0],s.lines[id])});
      if(d.type==='grid_source'&&d.initialState.enabled)sources.unshift({id,a,grid:true});
      if(d.type==='generator'&&s.closed[d.parameters.breaker])sources.push({id,a,grid:false,p:d.parameters});
    }
    const groups=[...new Set(ids.map(group))],adj=new Map(groups.map(g=>[g,[]]));
    for(const {a,b} of lines){adj.get(group(a)).push(group(b));adj.get(group(b)).push(group(a));}
    const buses={},meters={},supply={},used=new Set();
    for(const root of groups){
      if(used.has(root))continue;
      const component=[root];used.add(root);
      for(const g of component)for(const h of adj.get(g))if(!used.has(h)){used.add(h);component.push(h);}
      const inComponent=n=>component.includes(group(n));
      const members=ids.filter(inComponent), edges=lines.filter(e=>inComponent(e.a));
      const online=sources.filter(src=>inComponent(src.a)),ref=online[0];
      if(!ref){
        for(const n of members)buses[n]={source:null,kv:0,hz:null,pu:0,angle:null,load:[0,0],injection:[0,0]};
        continue;
      }
      const generators=online.filter(src=>!src.grid);
      const detached=generators.filter(({p})=>p.bus&&!members.includes(p.bus));
      if(detached.length)return {trip:detached,cause:'bus'};
      const demand=members.reduce((v,n)=>add(v,s.load[n]),[0,0]);
      if(!ref.grid&&demand[0]<=eps)return {trip:online,cause:'unloaded'};
      const slack=group(ref.a),other=component.filter(g=>g!==slack);
      const v0=[s.kv[ref.id]/nominal[ref.a],0];
      const net=Object.fromEntries(members.map(n=>[n,scale(s.load[n],-1)]));
      const followers=online.slice(1);
      // Steady-state governor droop (MW/Hz). Share reactive mismatch
      // by Mvar capability. Recalculate with solved losses on each iteration.
      const slope=src=>(src.p.ratedMW??1)/(nominalHz*(src.p.droop||0.04));
      const qWeight=src=>src.p.maxMvar??1;
      const totalSlope=generators.reduce((v,g)=>v+slope(g),0);
      const totalQ=generators.reduce((v,g)=>v+qWeight(g),0);
      const dispatch=generators.reduce((v,g)=>add(v,s.generation[g.id]),[0,0]);
      const Y=other.map(()=>other.map(()=>[0,0])), boundary=other.map(()=>[0,0]);
      const pq=other.map(()=>[0,0]);
      for(const n of members){
        const i=other.indexOf(group(n));if(i>=0)pq[i]=add(pq[i],scale(net[n],1/base));
      }
      for(const e of edges){
        const a=group(e.a),b=group(e.b);if(a===b)continue;
        for(const [g,h] of [[a,b],[b,a]]){
          const i=other.indexOf(g),j=other.indexOf(h);if(i<0)continue;
          Y[i][i]=add(Y[i][i],e.y);
          if(j>=0)Y[i][j]=sub(Y[i][j],e.y);
          else boundary[i]=add(boundary[i],mul(e.y,v0));
        }
      }
      const linear=factor(Y);
      let volts=other.map(()=>v0), converged=false,hz=nominalHz;
      const voltage=n=>group(n)===slack?v0:volts[other.indexOf(group(n))];
      for(let k=0;k<80;k++){
        let mismatch=[0,0];
        if(!ref.grid){
          mismatch=sub(demand,dispatch);
          for(const e of edges){
            const dv=sub(voltage(e.a),voltage(e.b));
            mismatch=add(mismatch,scale(conj(e.y),base*abs(dv)**2));
          }
          hz=nominalHz-mismatch[0]/totalSlope;
        }
        const injections=pq.slice();
        for(const src of followers){
          const power=ref.grid?s.generation[src.id]:add(s.generation[src.id],
            [mismatch[0]*slope(src)/totalSlope,mismatch[1]*qWeight(src)/(totalQ||1)]);
          supply[src.id]=power;
          const i=other.indexOf(group(src.a));
          if(i>=0)injections[i]=add(injections[i],scale(power,1/base));
        }
        if(volts.some(v=>!Number.isFinite(abs(v))||abs(v)<1e-9))break;
        const next=linear(injections.map((z,i)=>add(boundary[i],conj(div(z,volts[i])))));
        const delta=Math.max(0,...next.map((v,i)=>abs(sub(v,volts[i]))));
        volts=next;if(delta<1e-9){converged=true;break;}
      }
      if(!converged || volts.some(v=>!Number.isFinite(abs(v))||abs(v)<0.05)){
        if(!ref.grid)return {trip:online,cause:'collapse'};
        throw Error('No converged voltage solution. Review simulated loading and line settings.');
      }
      for(const src of followers)net[src.a]=add(net[src.a],supply[src.id]);
      const residual=Object.fromEntries(members.map(n=>[n,net[n]]));
      for(const e of edges){
        const va=voltage(e.a),vb=voltage(e.b), ipu=mul(sub(va,vb),e.y);
        const from=scale(mul(va,conj(ipu)),base),to=scale(mul(vb,conj(ipu)),base);
        meters[e.id]={from,to};residual[e.a]=sub(residual[e.a],from);residual[e.b]=add(residual[e.b],to);
      }
      supply[ref.id]=scale(Object.values(residual).reduce(add,[0,0]),-1);
      for(const src of generators){
        const {p,id}=src,[mw,q]=supply[id];
        if(mw < -eps)return {trip:[src],cause:'reverse'};
        if(mw>p.ratedMW+eps||Math.abs(q)>p.maxMvar+eps||abs(supply[id])>p.ratedMVA+eps)
          return {trip:[src],cause:'capacity'};
      }
      if(!ref.grid){
        if(Math.abs(hz-nominalHz)>2.5+eps)return {trip:online,cause:'frequency'};
        if(members.some(n=>Math.abs(abs(voltage(n))-1)>0.10+eps))return {trip:online,cause:'voltage'};
      }
      residual[ref.a]=add(residual[ref.a],supply[ref.id]);
      net[ref.a]=add(net[ref.a],supply[ref.id]);
      for(const n of members){
        const v=voltage(n);
        buses[n]={source:ref.id,kv:abs(v)*nominal[n],hz,pu:abs(v),angle:Math.atan2(v[1],v[0])*180/Math.PI,load:s.load[n],injection:net[n]};
      }
      // KCL determines the transfer through a closed ideal contact only when it
      // is a bridge in the contact group. Parallel ideal paths have no unique split.
      const closed=switches.filter(e=>inComponent(e.a));
      for(const edge of closed){
        const side=new Set([edge.a]);
        for(const n of side)for(const e of closed){
          if(e===edge)continue;
          if(e.a===n)side.add(e.b);if(e.b===n)side.add(e.a);
        }
        const flow=side.has(edge.b)?null:[...side].map(n=>residual[n]).reduce(add,[0,0]);
        meters[edge.id]={from:flow,to:flow};
      }
    }
    for(const d of model.equipment)if(contact(d)||passive(d)){
      const m=meters[d.equipmentId]??={from:[0,0],to:[0,0]};
      d.terminals.forEach(({nodeId},i)=>{
        const flow=i?m.to:m.from, kv=buses[nodeId].kv;
        m[i?'toA':'fromA']=flow===null?null:kv?1000*abs(flow)/(Math.sqrt(3)*kv):0;
      });
    }
    return {buses,meters,supply};
  }
  return {initial,solve,contact,passive,causes};


})();
export default engine;
