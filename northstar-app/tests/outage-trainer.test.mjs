import assert from 'node:assert/strict';
import test from 'node:test';
import engine from '../outage-trainer-model.js';
import station from '../outage-trainer-assets/station.js';
const close=(a,b,eps=1e-6)=>assert.ok(Math.abs(a-b)<eps,`${a} differs from ${b}`);
test('each station feeder maps its documented ampacity to its own solved branch',()=>{
  const byId=new Map(station.equipment.map(d=>[d.equipmentId,d]));
  const state=engine.initial(station);
  state.load['IS-B1']=[4,1];
  const {meters}=engine.solve(station,state);
  for(const [site,limit] of [['IS',315],['TF',1060],['IR',1060]]){
    for(const i of [1,2]){
      const branch=byId.get(`CTS-${site}L${i}`).parameters.meteredBranch;
      assert.equal(branch,`${site}-LINE${i}`);
      assert.equal(byId.get(branch).parameters.circuitLimitA,limit);
      assert.ok(Number.isFinite(meters[branch].fromA));
    }
  }
  assert.ok(meters['IS-LINE1'].fromA>0);
  close(meters['IS-LINE2'].fromA,0);
});
function device(equipmentId,type,ends,parameters={},initialState={}){
  return {equipmentId,type,terminals:ends.map(nodeId=>({nodeId})),parameters,initialState};
}
function circuit(){
  return {assumptions:{baseMVA:10},nodes:[['a',10],['b',10],['c',10],['d',1],['g',1]].map(([nodeId,nominalKVLL])=>({nodeId,nominalKVLL})),
    equipment:[device('source','grid_source',['a'],{nominalKVLL:10},{enabled:true}),
      device('feed','breaker',['a','b'],{},{position:'closed'}),
      device('line','line',['b','c'],{xPu:0.1,rPu:0.05}),device('tx','transformer_2w',['c','d'],{xPu:0.08}),
      device('52','breaker',['d','g'],{},{position:'open'}),device('unit','generator',['g'],{breaker:'52'},{requestedMW:0.5})]};
}
test('both ends match an independent two-bus AC solution and transformer current ratio',()=>{
  const m=circuit(),s=engine.initial(m);s.load.d=[2,.5];
  const r=engine.solve(m,s), zR=.05,zX=.18,p=.2,q=.05;
  // |Vs|² = u + 2(RP+XQ) + |Z|²|S|²/u, u=|Vr|².
  const t=1-2*(zR*p+zX*q),u=(t+Math.sqrt(t*t-4*(zR*zR+zX*zX)*(p*p+q*q)))/2;
  close(r.buses.d.kv,Math.sqrt(u));
  const amps=Math.hypot(2,.5)*1000/(Math.sqrt(3)*Math.sqrt(u));
  close(r.meters.tx.toA,amps);close(r.meters.tx.fromA,amps/10);
  close(r.meters.tx.to[0],2);close(r.meters.tx.to[1],.5);
  close(r.supply.source[0]-2,3*(amps/10)**2*0.5/1e6);
  close(r.meters.feed.from[0],r.supply.source[0]);close(r.meters['52'].fromA,0);
});
test('open contacts preserve independent terminal voltages and generator islands balance demand',()=>{
  const m=circuit(),s=engine.initial(m);s.closed.feed=false;s.load.c=[.3,.1];
  let r=engine.solve(m,s);close(r.buses.a.kv,10);close(r.buses.b.kv,0);close(r.buses.c.load[0],0);
  s.closed['52']=true;r=engine.solve(m,s);
  assert.equal(r.buses.c.source,'unit');close(r.supply.unit[0],.3);
  assert.ok(r.meters.tx.from[0]<0);close(r.meters.feed.fromA,0);
  s.closed.feed=true;r=engine.solve(m,s);
  assert.ok(r.supply.source[0]<0);close(r.supply.unit[0],.5);
});
test('parallel finite branches split current by admittance, parallel ideal contacts are indeterminate',()=>{
  const m=circuit();m.equipment.push(device('parallel','line',['b','c'],{xPu:.2,rPu:.1}));
  m.equipment.push(device('tie','breaker',['a','b'],{},{position:'closed'}));
  const s=engine.initial(m);s.load.d=[2,.5];const r=engine.solve(m,s);
  close(r.meters.line.fromA,2*r.meters.parallel.fromA);
  assert.equal(r.meters.tie.fromA,null);assert.equal(r.meters.feed.fromA,null);
});
test('copied model meters cover every electrical terminal and branch',()=>{
  const r=engine.solve(station,engine.initial(station));
  assert.equal(Object.keys(r.buses).length,station.nodes.length);
  for(const d of station.equipment.filter(d=>engine.passive(d)||engine.contact(d)))assert.ok(r.meters[d.equipmentId]);
  assert.equal(station.equipment.filter(d=>d.type==='generator').length,21);
});

test('last feed loss trips unloaded units and leaves unrelated units on grid; restoration needs an explicit close',()=>{
  const s=engine.initial(station);
  for(const id of ['TF-52G1','TF-52G2','TF-52G4','TF-52BT'])s.closed[id]=true;
  s.closed['TF-52L1']=false;
  let r=engine.solve(station,s);
  close(r.buses['TF-B1'].hz,60);
  assert.ok(r.supply['TF-G1']);
  s.closed['TF-52BT']=false;
  r=engine.solve(station,s);
  assert.deepEqual(r.electrical.tripped,{'TF-G1':'unloaded','TF-G2':'unloaded'});
  assert.equal(r.buses['TF-B1'].hz,null);
  close(r.buses['TF-B1'].kv,0);
  close(r.meters['TF-52G1'].fromA,0);
  assert.ok(r.supply['TF-G4']);
  assert.equal(s.closed['TF-52G1'],true,'input snapshot preserved');
  r.electrical.closed['TF-52L1']=true;
  r=engine.solve(station,r.electrical);
  assert.equal(r.supply['TF-G1'],undefined);
  r.electrical.closed['TF-52G1']=true;
  r=engine.solve(station,r.electrical);
  assert.ok(r.supply['TF-G1']);
  assert.equal(r.electrical.tripped['TF-G1'],undefined);
});

test('loaded island shares MW and Mvar, then trips remaining unit when a breaker opens',()=>{
  const s=engine.initial(station);
  s.closed['TF-52L1']=false;
  s.closed['TF-52G1']=s.closed['TF-52G2']=true;
  s.load['TF-B1']=[6,2];
  const r=engine.solve(station,s);
  for(const id of ['TF-G1','TF-G2']){
    close(r.supply[id][0],3);close(r.supply[id][1],1);
    close(r.buses[id+'-TERMINAL'].hz,58.8);
  }
  close(r.meters['TF-52G1'].fromA,1000*Math.sqrt(10)/(Math.sqrt(3)*12.5));
  s.closed['TF-52G1']=false;
  const loss=engine.solve(station,s,r.electrical);
  assert.deepEqual(loss.electrical.tripped,{'TF-G1':'breaker','TF-G2':'capacity'});
  close(loss.buses['TF-B1'].load[0],0);
});

test('loss of an upstream grid feed includes transformer and line losses in island frequency',()=>{
  const s=engine.initial(station);
  s.closed['IR-A1L93']=false;
  s.closed['IS-52G1']=s.closed['IS-52G2']=true;
  s.load['CTS-M1']=[3,0.2];
  s.lines['IS-LINE1'][0]=0.01;
  const r=engine.solve(station,s);
  const [p,q]=r.supply['IS-G1'];
  close(p,r.supply['IS-G2'][0]);close(q,r.supply['IS-G2'][1]);
  assert.ok(2*p>3&&2*q>0.2);
  close(r.buses['CTS-M1'].hz,60-(p-1)*60*0.04/10);
  close(r.buses.GRID230.hz,60);
});

test('reverse power trips one machine and the other keeps the island alive',()=>{
  const s=engine.initial(station);
  s.closed['TF-52L1']=false;
  s.closed['TF-52G1']=s.closed['TF-52G2']=true;
  s.generation['TF-G1']=[3,0];s.generation['TF-G2']=[0,0];
  s.load['TF-B1']=[1,0];
  const r=engine.solve(station,s);
  assert.deepEqual(r.electrical.tripped,{'TF-G2':'reverse'});
  close(r.supply['TF-G1'][0],1);
  close(r.buses['TF-B1'].hz,61.2);
});

test('island limits, disconnected bus and failed voltage solutions open 52G',()=>{
  for(const [params,pq,kv,cause] of [
    [{maxMvar:0.1},[0.4,0.2],1,'capacity'],
    [{ratedMVA:0.42},[0.4,0.2],1,'capacity'],
    [{},[0.4,0],0.85,'voltage'],
    [{droop:0.2},[0.9,0],1,'frequency'],
    [{bus:'a'},[0.4,0],1,'bus'],
    [{},[1000,500],1,'collapse']
  ]){
    const m=circuit(),s=engine.initial(m);
    Object.assign(m.equipment.at(-1).parameters,params);
    s.closed.feed=false;s.closed['52']=true;s.load.c=pq;s.kv.unit=kv;
    const r=engine.solve(m,s);
    assert.equal(r.electrical.tripped.unit,cause);
    assert.equal(r.electrical.closed['52'],false);
    assert.equal(r.buses.c.source,null);
  }
});
