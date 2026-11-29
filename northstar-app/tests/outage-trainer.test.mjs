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
