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
    const s={closed:{},lines:{},kv:{},load:{},generation:{}};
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
  function solve(model,s) {
    const base=model.assumptions.baseMVA;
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
      if(d.type==='generator'&&s.closed[d.parameters.breaker])sources.push({id,a,grid:false});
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
        for(const n of members)buses[n]={source:null,kv:0,pu:0,angle:null,load:[0,0],injection:[0,0]};
        continue;
      }
      const slack=group(ref.a),other=component.filter(g=>g!==slack);
      const v0=[s.kv[ref.id]/nominal[ref.a],0];
      const net=Object.fromEntries(members.map(n=>[n,scale(s.load[n],-1)]));
      for(const src of online.slice(1)){
        supply[src.id]=s.generation[src.id];net[src.a]=add(net[src.a],supply[src.id]);
      }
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
      let volts=other.map(()=>v0), converged=false;
      for(let k=0;k<80;k++){
        const next=linear(pq.map((z,i)=>add(boundary[i],conj(div(z,volts[i])))));
        const delta=Math.max(0,...next.map((v,i)=>abs(sub(v,volts[i]))));
        volts=next;if(delta<1e-9){converged=true;break;}
      }
      if(!converged || volts.some(v=>!Number.isFinite(abs(v))||abs(v)<0.05))
        throw Error('No converged voltage solution. Review simulated loading and line settings.');
      const voltage=n=>group(n)===slack?v0:volts[other.indexOf(group(n))];
      const residual=Object.fromEntries(members.map(n=>[n,net[n]]));
      for(const e of edges){
        const va=voltage(e.a),vb=voltage(e.b), ipu=mul(sub(va,vb),e.y);
        const from=scale(mul(va,conj(ipu)),base),to=scale(mul(vb,conj(ipu)),base);
        meters[e.id]={from,to};residual[e.a]=sub(residual[e.a],from);residual[e.b]=add(residual[e.b],to);
      }
      supply[ref.id]=scale(Object.values(residual).reduce(add,[0,0]),-1);
      residual[ref.a]=add(residual[ref.a],supply[ref.id]);
      net[ref.a]=add(net[ref.a],supply[ref.id]);
      for(const n of members){
        const v=voltage(n);
        buses[n]={source:ref.id,kv:abs(v)*nominal[n],pu:abs(v),angle:Math.atan2(v[1],v[0])*180/Math.PI,load:s.load[n],injection:net[n]};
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
  return {initial,solve,contact,passive};


})();
export default engine;
