import model from './outage-trainer-assets/station.js';
import engine from './outage-trainer-model.js';

const devices=new Map(model.equipment.map(d=>[d.equipmentId,d]));
const nodes=new Map(model.nodes.map(n=>[n.nodeId,n]));
const units=model.equipment.filter(d=>d.type==='generator');
const grid=model.equipment.find(d=>d.type==='grid_source');
const branches=model.equipment.filter(d=>engine.contact(d)||engine.passive(d));
const busNames=['CTS-A1','CTS-M1','CTS-T8LV','CTS-T9LV','IS-B1','IS-B2','TF-B1','TF-B2','IR-B1','IR-B2','IR-B600'];
const html=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(n,k=2)=>Number.isFinite(n)?(Math.abs(n)<0.5*10**-k?0:n).toFixed(k):'—';
const initial=()=>({electrical:engine.initial(model),hold:{},delay:{}});
let run=initial(), journal=[], start=Date.now(), artwork='', renderCurrent=null;
let reading,solveError='',moving=null;
const undoStack=[],redoStack=[];
function remember(kind,label,before,after,gesture=null){
  // Model and camera snapshots are replaced on edit. One drag or wheel burst shares a gesture.
  const last=undoStack.at(-1);
  if(gesture&&last?.gesture===gesture&&!redoStack.length){
    last.after=after;
    return false;
  }
  redoStack.length=0;
  undoStack.push({kind,label,before,after,gesture});
  if(undoStack.length>150)undoStack.shift();
  return true;
}
function calculate(){
  try{reading=engine.solve(model,run.electrical);solveError='';}
  catch(e){reading=null;solveError=e.message;}
}
calculate();
const faceLabel=d=>d.label && d.label!==d.equipmentId?d.label+' · '+d.equipmentId:d.equipmentId;
const stateName=b=>b?(b.source?(b.source===grid.equipmentId?'Grid':'Island'):'Dead'):'Unknown';
const liveClass=b=>b?(b.source?'live':'dead'):'unknown';
const time=()=>Math.max(0,(Date.now()-start)/1000);
const log=message=>journal.unshift({at:time(),message});
const row=(cells)=>'<tr>'+cells.map(x=>'<td>'+x+'</td>').join('')+'</tr>';
const table=(labels,body)=>'<div class="ot-scroll"><table><thead><tr>'+labels.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>';
const button=(label,attrs)=>'<button type="button" class="btn" '+attrs+'>'+html(label)+'</button>';
const deviceBtn=d=>button(faceLabel(d),'data-device="'+html(d.equipmentId)+'"');
const voltageText=b=>fmt(b?.kv,3)+' kV · '+fmt(b?.hz)+' Hz';
const meterState=n=>{const b=reading?.buses[n];return '<button type="button" data-inspect-node="'+html(n)+'" class="ot-bus '+liveClass(b)+'">'+html(n)+' · '+stateName(b)+' · '+voltageText(b)+'</button>';};
const amperes=(pq,b)=>!pq||!b?null:b.kv?1000*Math.hypot(...pq)/(Math.sqrt(3)*b.kv):0;
function sourceMeter(d){
  const id=d.equipmentId,b=reading?.buses[d.terminals[0].nodeId];
  const pq=reading?(reading.supply[id]||[0,0]):null,mva=pq&&Math.hypot(...pq);
  const cause=engine.causes[run.electrical.tripped[id]];
  const state=cause?'Tripped':!reading?'Unknown':!reading.supply[id]?'Offline':b.source===grid.equipmentId?'Grid':'Islanded';
  return {b,pq,mva,amps:amperes(pq,b),pf:mva>1e-6?Math.abs(pq[0])/mva:null,state,cause};
}
function unitEvents(before,result,attemptedClose){
  const messages=[];
  for(const d of units){
    const id=d.equipmentId,n=d.terminals[0].nodeId,cause=result.electrical.tripped[id];
    if(cause&&(cause!==before?.electrical.tripped[id]||attemptedClose===d.parameters.breaker))
      messages.push(id+' · Tripped · '+engine.causes[cause]+' · '+d.parameters.breaker+' open');
    else if(result.supply[id]&&stateName(result.buses[n])==='Island'&&stateName(before?.buses[n])!=='Island')
      messages.push(id+' · Islanded · '+voltageText(result.buses[n]));
  }
  messages.forEach(log);
  return messages.join(' / ');
}
const incident=new Map(model.nodes.map(({nodeId})=>[nodeId,model.equipment.filter(d=>d.type!=='bus'&&d.terminals.some(t=>t.nodeId===nodeId))]));
const position=d=>d.initialState.lockout?'reset':typeof run.electrical.closed[d.equipmentId]==='boolean'?(run.electrical.closed[d.equipmentId]?'closed':'open'):'unknown';
const positionText=d=>({closed:'Closed',open:'Open',reset:'Manual reset required',unknown:'Position unavailable'})[position(d)];
const controlKey='outage-trainer.viewport.v1';
function viewportControls(){
  const defaults={pan:true,zoom:true,box:true};
  try{
    const saved=JSON.parse(localStorage.getItem(controlKey));
    for(const key of Object.keys(defaults))if(typeof saved?.[key]==='boolean')defaults[key]=saved[key];
  }catch{}
  return defaults;
}
const held=id=>run.hold[id] || time()<(run.delay[id]||0);
function indicateContact(g,d){
  if(!engine.contact(d))return;
  g.dataset.position=position(d);
  const closed=run.electrical.closed[d.equipmentId];
  const bar=g.querySelector('[data-position-bar]');
  if(bar)bar.setAttribute('d',closed?'M-13 0 H13':'M0 -13 V13');
  const blade=d.type==='isolator'&&g.querySelector('[data-switch-blade],path[d^="M-20 0L"]');
  if(blade){blade.setAttribute('data-switch-blade','');blade.setAttribute('d',closed?'M-20 0L20 0':'M-20 0L12 -22');}
}
function blocked(d,closing){
  if(moving)return 'Another device is travelling.';
  if(d.controlBlocked)return d.verification?.note||'Fixed model boundary.';
  if(d.initialState.lockout||d.initialState.dc===false||d.initialState.remote===false||d.initialState.mechanismHealthy===false)return 'Device control is unavailable.';
  if(d.parameters.associatedBreaker && run.electrical.closed[d.parameters.associatedBreaker])return 'Associated breaker is closed.';
  if(closing && d.parameters.generatorRef && held(d.parameters.generatorRef))return 'Generator release condition has not been met.';
  if(closing){
    if(!reading)return 'Resolve the power-flow error before closing.';
    const unit=devices.get(d.parameters.generatorRef);
    if(unit&&!reading.buses[unit.parameters.bus]?.source)return 'Station bus is dead. Restore a supply before closing the unit breaker.';
    const [a,b]=d.terminals.map(t=>reading.buses[t.nodeId].source);
    if(a && b && a!==b)return 'Independent energized islands. Synchronizing transients are outside this model.';
  }
  return '';
}
function pulse(d,closing){
  const id=d.equipmentId,reason=blocked(d,closing);
  if(reason || run.electrical.closed[id]===closing){log(id+' · command declined · '+(reason||'Already in requested position'));return;}
  moving=id;log(id+' · '+(closing?'close':'trip')+' pulse');
  setTimeout(()=>{
    const next=structuredClone(run);
    moving=null;
    next.electrical.closed[id]=closing;
    try{
      const result=engine.solve(model,next.electrical,run.electrical);
      next.electrical=result.electrical;
      remember('model',id+(closing?' close':' trip'),run,next);
      log(id+' · '+(next.electrical.closed[id]?'closed':'open')+' indication');
      result.action={id,events:unitEvents(reading,result,closing?id:null)};
      reading=result;run=next;solveError='';
    }catch(e){solveError=id+' · Operation not applied. '+e.message;log(solveError);}
    renderCurrent?.();
  },closing?d.parameters.closeDelayMs:d.parameters.openDelayMs);
}
function renderMeters(){
  const sourceRows=[grid,...units].map(d=>{
    const {b,pq,mva,amps,pf,state,cause}=sourceMeter(d);
    return row([deviceBtn(d),'<b data-unit-state="'+state+'">'+state+'</b>',fmt(b?.kv,3),fmt(b?.hz),fmt(pq?.[0],3),fmt(pq?.[1],3),fmt(mva,3),fmt(amps,1),fmt(pf,3),cause||'']);
  }).join('');
  const busRows=model.nodes.map(({nodeId:n})=>{
    const b=reading?.buses[n];
    const netA=amperes(b?.injection,b);
    return row([meterState(n),fmt(b?.pu,4),fmt(b?.angle),fmt(b?.load[0],3),fmt(b?.load[1],3),fmt(b?.injection[0],3),fmt(b?.injection[1],3),fmt(netA,1)]);
  }).join('');
  const lineRows=branches.map(d=>{
    const m=reading?.meters[d.equipmentId],[a,b]=d.terminals.map(t=>t.nodeId);
    return row([deviceBtn(d),meterState(a),meterState(b),fmt(m?.from?.[0],3),fmt(m?.from?.[1],3),fmt(m?.to?.[0],3),fmt(m?.to?.[1],3),fmt(m?.fromA,1),fmt(m?.toA,1),fmt(m?.from&&m?.to?(m.from[0]-m.to[0])*1000:null,2)]);
  }).join('');
  return '<h2>Source meters</h2><p>Simulated steady-state values. Frequency is undefined on a dead terminal (—).</p>'+table(['Source','State','kV','Hz','MW','Mvar','MVA','A','|PF|','Trip cause'],sourceRows)+
    '<h2>Bus and terminal meters</h2><p>Injection is generation minus served load at this node. Angles use the local island reference.</p>'+
    table(['Terminal / kV / Hz','pu','Angle (°)','Load MW','Load Mvar','Net MW','Net Mvar','Net A'],busRows)+
    '<h2>Line, transformer and switch meters</h2><p>Positive flow runs from the first terminal to the second. Parallel ideal contacts can have an indeterminate current split (—).</p>'+
    table(['Device','From','To','From MW','From Mvar','To MW','To Mvar','From A','To A','Loss kW'],lineRows);
}
function connections(area){
  const layout=model.layouts[area];
  const linework=layout.wires.map(([n,path])=>'<g data-inspect-node="'+html(n)+'" role="button" aria-label="'+html(n)+'"><path d="'+path+'" class="ot-wire '+liveClass(reading?.buses[n])+'"/><path d="'+path+'" class="ot-wire-hit"/></g>').join('');
  const symbols=layout.positions.map(([kind,id,x,y])=>{
    const d=devices.get(id),b=reading?.buses[id],isNode=kind==='bus';
    const detail=isNode?stateName(b)+' · '+fmt(b?.kv,3)+' kV':engine.contact(d)?
      (moving===id?'Travelling':positionText(d)):
      fmt(reading?.meters[id]?.from?.[0],3)+' MW';
    return '<g transform="translate('+x+' '+y+')" '+(isNode?'class="ot-node '+liveClass(b)+'" data-inspect-node="'+html(id)+'"':'class="ot-contact" data-model-device="'+html(id)+'"'+(engine.contact(d)?' data-position="'+position(d)+'"':''))+' role="button" tabindex="0" aria-label="'+html(id+' · '+detail)+'"'+
      '><rect x="-69" y="-20" width="138" height="40" rx="4"/><text y="-2">'+html(id)+'</text><text class="ot-value" y="13">'+html(detail)+'</text></g>';
  }).join('');
  return '<label>Station <select aria-label="Connection station">'+Object.keys(model.layouts).map(key=>'<option '+(key===area?'selected':'')+'>'+key+'</option>').join('')+
    '</select></label><p>Each conductor takes its colour from its connected terminal. Scroll across the drawing to follow a circuit.</p>'+
    '<div class="ot-network" tabindex="0"><svg width="'+layout.w+'" height="'+layout.h+'" viewBox="0 0 '+layout.w+' '+layout.h+'" aria-label="'+area+' electrical connections">'+linework+symbols+'</svg></div>'+
    '<details><summary>All terminal connections</summary>'+table(['Device','First terminal','Connection','Second terminal'],branches.map(d=>{
    const [a,b]=d.terminals.map(t=>t.nodeId);
    const wire=n=>'<span aria-hidden="true" class="ot-conn '+liveClass(reading?.buses[n])+'"></span>';
    const middle=engine.contact(d)?(run.electrical.closed[d.equipmentId]?' Closed ':' ○ Open ○ '):d.type==='line'?' Line ':' Transformer ';
    return row([deviceBtn(d),meterState(a),wire(a)+middle+wire(b),meterState(b)]);
  }).join(''))+'</details>';
}
function numberField(name,label,value,min,max,step='any'){
  return '<label>'+label+'<input required type="number" name="'+name+'" value="'+value+'" min="'+min+'" max="'+max+'" step="'+step+'"></label>';
}
function loadSetup(data){
  // Revision 3 adds documented ratings to the same revision 2 network.
  if(data?.modelId!==model.modelId||![2,model.revision].includes(data.revision)||data.version!==1)throw Error('Choose a setup saved from this station revision.');
  const saved=data.setup,s=initial(),out=s.electrical;
  const number=(v,min,max)=>{if(!Number.isFinite(v)||v<min||v>max)throw Error('Setup contains an invalid measurement or setting.');return v;};
  const flag=v=>{if(typeof v!=='boolean')throw Error('Invalid switch or hold state.');return v;};
  for(const [id,base] of Object.entries(out.closed)){
    const value=flag(saved.electrical.closed[id]);
    if(devices.get(id).controlBlocked&&value!==base)throw Error('Setup changes a fixed device.');
    out.closed[id]=value;
  }
  for(const id of nodes.keys()){
    const [p,q]=saved.electrical.load[id];out.load[id]=[number(p,0,1000),number(q,-500,500)];
  }
  for(const [id,base] of Object.entries(out.kv))out.kv[id]=number(saved.electrical.kv[id],base*.75,base*1.25);
  for(const d of model.equipment.filter(d=>d.type==='line')){
    const id=d.equipmentId,[r,x]=saved.electrical.lines[id];out.lines[id]=[number(r,0,5),number(x,0.00001,5)];
  }
  for(const d of units){
    const id=d.equipmentId,[p,q]=saved.electrical.generation[id],par=d.parameters;
    out.generation[id]=[number(p,0,par.ratedMW),number(q,-par.maxMvar,par.maxMvar)];
    const cause=saved.electrical.tripped?.[id];
    if(cause!=null){
      if(typeof cause!=='string'||!Object.hasOwn(engine.causes,cause)||out.closed[par.breaker])throw Error('Invalid unit trip state.');
      out.tripped[id]=cause;
    }
    s.delay[id]=number(saved.delay[id]??0,0,86400);s.hold[id]=flag(saved.hold[id]??false);
  }
  const result=engine.solve(model,out);
  s.electrical=result.electrical;
  run=s;reading=result;solveError='';start=Date.now();journal=[];log('Starting setup loaded');
  unitEvents(null,result);
  undoStack.length=redoStack.length=0;
}
export async function mount(root,embeddedDrawing){
  if(embeddedDrawing)artwork=embeddedDrawing;
  const tabs=['One-line','Connections','Metering','Instructor','Switching log'];
  const stations=['CTS','Island Falls','Twin Falls','Iroquois Falls'];
  const controls=viewportControls();
  const controlsMenu='<details class="ot-status ot-controls"><summary>Controls</summary><div>'+
    [['pan','Panning','Left-drag to pan. Click the wheel for auto-pan.'],['zoom','Zoom','Wheel or + / −'],['box','Box zoom','Shift + left-drag, or drag with panning off.']].map(([key,label,hint])=>
      '<label><input type="checkbox" data-gesture="'+key+'" '+(controls[key]?'checked':'')+'><span>'+label+'<small>'+hint+'</small></span></label>').join('')+
    button('Undo','data-history="undo" aria-keyshortcuts="Control+Z Meta+Z"')+' '+
    button('Redo','data-history="redo" aria-keyshortcuts="Control+Y Control+Shift+Z Meta+Shift+Z"')+'</div></details>';
  root.innerHTML='<div class="ot"><header class="ot-head"><h1>Trainer</h1><select aria-label="Trainer view">'+tabs.map(t=>'<option>'+t+'</option>').join('')+'</select>'+
    '<details class="ot-status"><summary>Indications</summary><div><p>Units · Green on grid, grey running islanded, red offline or tripped</p><p>Conductors · Green energized, red dead, amber unknown</p><p>Contacts · Green closed, red open, magenta reset or unavailable</p><div class="ot-strip"></div></div></details>'+controlsMenu+
    '<span class="ot-clock"></span>'+button('Pop out','data-pop title="Open switching window"')+'</header>'+
    '<p class="ot-error" role="alert"></p><div class="ot-view"></div>'+
    '<dialog aria-labelledby="ot-face-title"><header><h2 id="ot-face-title"></h2>'+button('×','data-dismiss aria-label="Close faceplate"')+'</header><div class="ot-face"></div></dialog></div>';
  const host=root.querySelector('.ot'), view=host.querySelector('.ot-view'), dlg=host.querySelector('dialog'), face=dlg.querySelector('.ot-face');
  const titleBar=dlg.querySelector('header');
  let dragOffset=null, faceWindow=null;
  function positionFace(left,top){
    const viewport=dlg.ownerDocument.defaultView;
    const rect=dlg.getBoundingClientRect();
    dlg.style.left=Math.max(0,Math.min(left,viewport.innerWidth-rect.width))+'px';
    dlg.style.top=Math.max(0,Math.min(top,viewport.innerHeight-rect.height))+'px';
    dlg.classList.add('ot-positioned');
  }
  function fitFace(){
    if(dlg.open && dlg.classList.contains('ot-positioned')){
      const rect=dlg.getBoundingClientRect();
      positionFace(rect.left,rect.top);
    }
  }
  const faceBounds=new ResizeObserver(fitFace);
  titleBar.onpointerdown=e=>{
    if(!e.isPrimary || e.button!==0 || e.target.closest('button'))return;
    const rect=dlg.getBoundingClientRect();
    dragOffset={id:e.pointerId,x:e.clientX-rect.left,y:e.clientY-rect.top};
    titleBar.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  titleBar.onpointermove=e=>{
    if(dragOffset?.id===e.pointerId)positionFace(e.clientX-dragOffset.x,e.clientY-dragOffset.y);
  };
  titleBar.onlostpointercapture=()=>{dragOffset=null;};
  dlg.addEventListener('close',()=>{
    if(dlg.open)return;
    faceBounds.disconnect();
    faceWindow?.removeEventListener('resize',fitFace);
    faceWindow=null;
  });
  function openFace(){
    if(dlg.open){dlg.querySelector('[data-dismiss]').focus();return;}
    dlg.showModal();
    faceWindow?.removeEventListener('resize',fitFace);
    faceWindow=dlg.ownerDocument.defaultView;
    faceWindow.addEventListener('resize',fitFace);
    faceBounds.observe(dlg);
    fitFace();
  }
  const nav=host.querySelector('[aria-label="Trainer view"]');
  let tab='One-line',area='CTS',station='',selected=null,pending=null,opener=null;
  let camera=null,extent=null,pop=null,placeholder=null,selectedNode=null;
  const symbols=new Map();
  function historyControls(){
    for(const [name,stack,shortcut] of [['undo',undoStack,'Ctrl+Z'],['redo',redoStack,'Ctrl+Y or Ctrl+Shift+Z']]){
      const el=host.querySelector('[data-history="'+name+'"]');
      el.disabled=!stack.length||Boolean(moving)||pending!==null;
      el.title=[el.textContent,stack.at(-1)?.label,'('+shortcut+')'].filter(Boolean).join(' ');
    }
  }
  function stepHistory(redo){
    if(moving||pending!==null)return;
    const from=redo?redoStack:undoStack,to=redo?undoStack:redoStack;
    const entry=from.pop();if(!entry)return;
    entry.gesture=null;
    to.push(entry);
    const state=redo?entry.after:entry.before;
    if(entry.kind==='model'){
      run=state;calculate();log((redo?'Redo':'Undo')+' · '+entry.label);
    }else{
      tab='One-line';station=state.station;camera=state.camera;
    }
    paint();
  }
  function historyShortcut(e){
    const doc=e.currentTarget;
    if(host.ownerDocument!==doc||!host.isConnected||!host.getClientRects().length||e.defaultPrevented||e.isComposing)return;
    if(!host.contains(e.target)&&e.target!==doc.body&&e.target!==doc.documentElement)return;
    if(e.target.isContentEditable||e.target.closest?.('input,textarea,[role="textbox"]'))return;
    if(!(e.ctrlKey||e.metaKey)||e.altKey)return;
    const key=e.key.toLowerCase();
    if(key!=='z'&&!(key==='y'&&!e.shiftKey))return;
    e.preventDefault();stepHistory(key==='y'||e.shiftKey);
  }
  document.addEventListener('keydown',historyShortcut);
  nav.onchange=()=>{tab=nav.value;paint();};
  host.querySelector('.ot-controls').onchange=e=>{
    const key=e.target.dataset.gesture;
    if(!Object.hasOwn(controls,key))return;
    controls[key]=e.target.checked;
    try{localStorage.setItem(controlKey,JSON.stringify(controls));}catch{}
    syncControls();
  };
  for(const menu of host.querySelectorAll('.ot-head details'))menu.ontoggle=()=>{
    if(menu.open)for(const other of host.querySelectorAll('.ot-head details'))if(other!==menu)other.open=false;
  };
  function syncControls(){
    const drawing=view.querySelector('.ot-drawing');
    drawing?.classList.toggle('boxing',controls.box&&!controls.pan);
    drawing?.classList.toggle('panning',controls.pan);
    for(const scale of view.querySelectorAll('[data-scale]'))scale.disabled=!controls.zoom;
  }
  const metrics=items=>'<dl class="ot-metrics">'+items.map(([label,value])=>'<div><dt>'+html(label)+'</dt><dd>'+html(value)+'</dd></div>').join('')+'</dl>';
  function equipmentName(d){return symbols.get(d.equipmentId)?.name||d.label||d.equipmentId;}
  function deviceLink(d){
    return button(equipmentName(d),'data-model-device="'+html(d.equipmentId)+'" title="'+html(d.equipmentId)+'"');
  }
  function connectionDiagram(nodeId){
    const legs=incident.get(nodeId).map(d=>{
      const far=d.terminals.find(t=>t.nodeId!==nodeId)?.nodeId;
      const ends=far&&!busNames.includes(far)?incident.get(far).filter(next=>next!==d&&['line','transformer_2w','generator','grid_source'].includes(next.type)):[];
      const pos=engine.contact(d)?'<span class="ot-contact-state" data-position="'+position(d)+'">'+positionText(d)+'</span>':'';
      return '<li><div>'+deviceLink(d)+pos+'</div>'+(far?'<div class="ot-destination">'+meterState(far)+ends.map(deviceLink).join('')+'</div>':'')+'</li>';
    }).join('');
    return '<h3>Connections</h3>'+(legs?'<ul class="ot-branches">'+legs+'</ul>':'<p>No connections recorded.</p>');
  }
  function drawBus(nodeId){
    const b=reading?.buses[nodeId],base=nodes.get(nodeId).nominalKVLL;
    const amps=amperes(b?.injection,b);
    dlg.querySelector('h2').textContent=nodeId;
    face.innerHTML='<p class="ot-subtitle">'+(busNames.includes(nodeId)?'Bus':'Terminal')+' · '+fmt(base,base%1?1:0)+' kV nominal · '+(b?.source?'Energized · ':'')+stateName(b)+'</p>'+
      metrics([['Voltage',fmt(b?.kv,3)+' kV'],['Frequency',fmt(b?.hz)+' Hz'],['Per unit',fmt(b?.pu,4)+' pu'],['Phase angle',fmt(b?.angle)+'°'],['Net current',fmt(amps,1)+' A'],
        ['Served load',fmt(b?.load[0],3)+' MW / '+fmt(b?.load[1],3)+' Mvar'],['Net injection',fmt(b?.injection[0],3)+' MW / '+fmt(b?.injection[1],3)+' Mvar']])+connectionDiagram(nodeId);
  }
  function equipmentDetails(d){
    const m=reading?.meters[d.equipmentId],p=d.parameters,items=[];
    const circuit=p.meteredBranch?devices.get(p.meteredBranch):d;
    const limit=circuit?.parameters.circuitLimitA;
    if(limit){
      items.push(['Documented circuit limit',limit+' A']);
      const lineMeter=reading?.meters[circuit.equipmentId];
      if(Number.isFinite(lineMeter?.fromA)&&Number.isFinite(lineMeter.toA))
        items.push(['Simulated circuit loading',fmt(100*Math.max(lineMeter.fromA,lineMeter.toA)/limit,1)+'%']);
    }
    if(p.nameplateKV)items.push(['Nameplate voltage',[].concat(p.nameplateKV).join(' / ')+' kV']);
    if(p.coolingRatingsMVA)items.push(['Cooling-stage ratings',p.coolingRatingsMVA.join(' / ')+' MVA']);
    else if(p.ratedMVA!=null)items.push([d.type==='generator'||d.equipmentId==='IS-T1'?'Documented capacity':'Assumed model capacity',p.ratedMVA+' MVA']);
    if(p.secondaryRatedA)items.push(['LV winding rating',p.secondaryRatedA+' A']);
    if(p.busContinuousA)items.push(['Associated bus continuous rating',p.busContinuousA+' A']);
    if(p.normalTapMode)items.push(['Tap control','Normally manual. Actual position and ratio unavailable.']);
    if(p.ratedMW!=null)items.push(['Model output limit',p.ratedMW+' MW']);
    if(d.sourceRefs?.includes('flc-c07-rev02'))items.push(['Rating source','FLC-2.1-C-07 Rev 02, pp. 4–8']);
    if(p.nominalKVLL!=null)items.push(['Nominal voltage',p.nominalKVLL+' kV']);
    if(p.xPu!=null&&d.type!=='line')items.push(['Reactance',p.xPu+' pu']);
    if(d.type==='line'){
      const ends=d.terminals.map(t=>reading?.buses[t.nodeId]);
      const energized=ends.some(b=>b?.source);
      items.push(['Line status',energized?'Energized':ends.length&&ends.every(Boolean)?'Dead':'Unknown']);
      const contacts=new Set(d.terminals.flatMap(t=>incident.get(t.nodeId)).filter(item=>item.type==='breaker'||item.type==='circuit_breaker'));
      for(const breaker of contacts)items.push([equipmentName(breaker),moving===breaker.equipmentId?'Travelling':positionText(breaker)]);
    }
    if(d.type==='line'){const [r,x]=run.electrical.lines[d.equipmentId];items.push(['Series R / X',r+' / '+x+' pu']);}
    if(d.type==='generator'||d.type==='grid_source'){
      const {b,pq,amps,mva,pf,state,cause}=sourceMeter(d);
      items.unshift(['State',state+(cause?' · '+cause:'')],['Terminal',voltageText(b)],
        ['Output',fmt(pq?.[0],3)+' MW / '+fmt(pq?.[1],3)+' Mvar'],['Current',fmt(amps,1)+' A'],
        ['Apparent power',fmt(mva,3)+' MVA'],['Power factor |PF|',fmt(pf,3)]);
    }
    const terms=d.terminals.map(({nodeId},i)=>{
      const end=i?'to':'from',flow=m?.[end];
      return '<li>'+meterState(nodeId)+(m?'<small>'+(i?'To':'From')+' · '+fmt(flow?.[0],3)+' MW · '+fmt(flow?.[1],3)+' Mvar · '+fmt(m[end+'A'],1)+' A</small>':'')+'</li>';
    }).join('');
    return (items.length?metrics(items):'')+(terms?'<h3>Terminals and meters</h3><ol class="ot-equipment-ends">'+terms+'</ol>':'<p>'+html(d.verification?.note||'No terminals recorded.')+'</p>');
  }
  function drawFace(){
    dlg.classList.toggle('ot-inspector',Boolean(selectedNode||selected&&!engine.contact(selected)));
    if(selectedNode){drawBus(selectedNode);return;}
    const d=selected;if(!d)return;
    const template=symbols.get(d.equipmentId);
    const name=template?.name||d.label||d.equipmentId;
    dlg.querySelector('h2').textContent=name;
    if(pending!==null){
      face.innerHTML='<p>Send a '+(pending?'close':'trip')+' pulse?</p>'+
        button('Yes','data-yes')+' '+button('No','data-no autofocus');face.querySelector('[data-no]').focus();return;
    }
    const isSwitch=engine.contact(d),unit=d.type==='generator'?d:devices.get(d.parameters.generatorRef);
    if(isSwitch){
      const id=d.equipmentId,closed=run.electrical.closed[id],reason=blocked(d,!closed);
      const label=moving===id?'Travelling':positionText(d);
      const expanded=face.querySelector('.ot-device-details')?.open;
      const events=!moving&&reading?.action?.id===id?reading.action.events:'';
      face.innerHTML='<div class="ot-position" data-position="'+position(d)+'"><svg aria-hidden="true" viewBox="-36 -36 72 72"></svg><div><b>'+html(d.type.replaceAll('_',' '))+'</b><span>'+label+'</span></div></div>'+
        (d.controlBlocked?'':'<div class="actions">'+[false,true].map(action=>button(action?'Close':'Trip','data-command="'+Number(action)+'" '+(action===closed||blocked(d,action)?'disabled':''))).join('')+'</div>')+
        (reason?'<p class="ot-reason">'+html(reason)+'</p>':'')+
        (events?'<p role="status">'+html(events)+'</p>':'')+
        '<details class="ot-device-details" '+(expanded?'open':'')+'><summary>Equipment and meters</summary>'+equipmentDetails(d)+'</details>';
      const symbol=template?.glyph?.cloneNode(true);
      const svg=face.querySelector('svg');
      if(symbol){
        symbol.setAttribute('transform',(symbol.getAttribute('transform')||'').match(/rotate\([^)]*\)/)?.[0]||'');
        svg.append(symbol);
        for(const lead of symbol.querySelectorAll('[data-bus-node]'))lead.setAttribute('class','ot-wire '+liveClass(reading?.buses[lead.dataset.busNode]));
        indicateContact(symbol,d);
      }else svg.innerHTML='<path d="M0 -35v15m0 40v15"/><rect x="-20" y="-20" width="40" height="40"/><path d="'+(closed?'M0 -13v26':'M-13 0h26')+'"/>';
      return;
    }
    face.innerHTML='<p class="ot-subtitle">'+html(d.type==='transformer_2w'?'Two-winding transformer':d.type.replaceAll('_',' '))+'</p>'+equipmentDetails(d)+
      (unit?deviceBtn(devices.get(unit.parameters.breaker)):'');
  }
  function showBus(nodeId,el){
    if(!nodes.has(nodeId))return;
    if(!dlg.open)opener=el;
    selected=null;selectedNode=nodeId;pending=null;drawFace();
    openFace();
  }
  function showFace(id,el){
    const d=devices.get(id);if(!d)return;
    if(d.type==='bus'){showBus(d.terminals[0].nodeId,el);return;}
    if(!dlg.open)opener=el;
    selected=d;selectedNode=null;pending=null;drawFace();openFace();
  }
  function closeFace(){dlg.close();selected=null;selectedNode=null;pending=null;if(opener?.isConnected)opener.focus();else nav.focus();}
  function indicate(){
    for(const path of view.querySelectorAll('[data-bus-node]')){
      const n=path.dataset.busNode;
      path.classList.add('ot-wire',liveClass(reading?.buses[n]));
      if(!path.closest('[data-northstar-symbol]')&&path.localName==='path'){
        const hit=path.cloneNode(false);
        hit.removeAttribute('data-bus-node');
        hit.setAttribute('class','ot-wire-hit');
        if(path.dataset.line)hit.dataset.modelDevice=path.dataset.line;
        else hit.dataset.inspectNode=n;
        hit.setAttribute('role','button');hit.setAttribute('tabindex','0');
        hit.setAttribute('aria-label',path.dataset.line||n);path.after(hit);
      }
    }
    for(const g of view.querySelectorAll('svg g[data-device]')){
      const d=devices.get(model.drawingBindings[g.dataset.device]);if(!d)continue;
      if(!symbols.has(d.equipmentId))symbols.set(d.equipmentId,{name:g.querySelector('[data-device-label=primary]')?.textContent,glyph:g.querySelector('[data-northstar-symbol]')?.cloneNode(true)});
      const b=reading?.buses[d.terminals[0]?.nodeId];
      const st=d.type==='generator'?sourceMeter(d).state:engine.contact(d)?positionText(d):d.controlBlocked?'Unresolved':stateName(b);
      if(d.type==='generator')g.dataset.unitState=st;
      const operable=engine.contact(d)&&!d.controlBlocked;
      g.classList.toggle('ot-operable',operable);
      g.setAttribute('aria-label',faceLabel(d)+' · '+st+' · '+(operable?'Switch controls':'Inspect'));
      indicateContact(g,d);
      const glyph=g.querySelector('[data-northstar-symbol]');
      if(glyph&&['breaker','disconnect','circuit-switcher'].includes(glyph.dataset.northstarSymbol)&&!engine.contact(d))g.dataset.position='unknown';
    }
  }
  function setCamera(svg,rect,label,gesture){
    if(label&&camera&&['x','y','width','height'].some(k=>camera[k]!==rect[k])){
      if(remember('view',label,{station,camera},{station,camera:rect},gesture))historyControls();
    }
    camera={...rect};
    svg.setAttribute('viewBox',[rect.x,rect.y,rect.width,rect.height].join(' '));
  }
  function zoomAt(svg,factor,anchor,gesture){
    const point=anchor||{x:camera.x+camera.width/2,y:camera.y+camera.height/2};
    const width=Math.min(extent.width*2,Math.max(extent.width/400,camera.width/factor));
    const k=width/camera.width;
    setCamera(svg,{x:point.x+(camera.x-point.x)*k,y:point.y+(camera.y-point.y)*k,width,height:camera.height*k},'Zoom',gesture);
  }
  function wireViewport(drawing,svg){
    let drag=null,autoPan=null,suppress=false,wheelGesture,lastWheel=-Infinity;
    const point=(x,y)=>new DOMPoint(x,y).matrixTransform(svg.getScreenCTM().inverse());
    function panBy(dx,dy){
      const scale=svg.getScreenCTM().a;
      setCamera(svg,{...camera,x:camera.x+dx/scale,y:camera.y+dy/scale},'Pan',(drag||autoPan).gesture);
    }
    function stopAutoPan(){
      if(!autoPan)return;
      autoPan.win.cancelAnimationFrame(autoPan.frame);
      autoPan.win.removeEventListener('blur',stopAutoPan);
      autoPan=null;
      drawing.classList.remove('ot-autopan');
    }
    function startAutoPan(x,y){
      const win=drawing.ownerDocument.defaultView,bounds=drawing.getBoundingClientRect();
      autoPan={win,x,y,dx:0,dy:0,last:win.performance.now(),frame:0,gesture:Symbol()};
      drawing.style.setProperty('--pan-x',(x-bounds.left)+'px');
      drawing.style.setProperty('--pan-y',(y-bounds.top)+'px');
      drawing.classList.add('ot-autopan');
      win.addEventListener('blur',stopAutoPan);
      const speed=d=>Math.sign(d)*Math.max(0,Math.abs(d)-7)*0.009;
      function tick(now){
        if(!drawing.isConnected||!controls.pan||drawing.ownerDocument.defaultView!==win){stopAutoPan();return;}
        const dt=Math.min(now-autoPan.last,40);autoPan.last=now;
        if(autoPan.dx||autoPan.dy)panBy(speed(autoPan.dx)*dt,speed(autoPan.dy)*dt);
        autoPan.frame=win.requestAnimationFrame(tick);
      }
      autoPan.frame=win.requestAnimationFrame(tick);
    }
    syncControls();
    drawing.onwheel=e=>{
      if(!controls.zoom)return;
      e.preventDefault();
      const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?drawing.clientHeight:1);
      if(e.timeStamp-lastWheel>300)wheelGesture=Symbol();
      lastWheel=e.timeStamp;
      zoomAt(svg,Math.exp(-Math.max(-400,Math.min(400,delta))*.0025),point(e.clientX,e.clientY),drag?.gesture||autoPan?.gesture||wheelGesture);
    };
    drawing.onpointerdown=e=>{
      if(autoPan){stopAutoPan();suppress=true;e.preventDefault();return;}
      if(drag||e.button>1)return;
      suppress=false;
      const touch=e.pointerType==='touch';
      const box=controls.box&&e.button===0&&(e.shiftKey||!controls.pan||touch);
      if(!box&&!controls.pan)return;
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,button:e.button,box,active:false,gesture:Symbol()};
      if(box)drawing.classList.add('ot-box-drag');
      if(touch&&box&&controls.pan){
        drag.hold=setTimeout(()=>{
          drag.box=false;
          drawing.classList.remove('ot-box-drag');
          drawing.classList.add('ot-grabbing');
        },300);
      }
      if(e.button===1){
        e.preventDefault();drawing.focus({preventScroll:true});
        drawing.setPointerCapture(e.pointerId);
        drawing.classList.add('ot-grabbing');
      }
    };
    drawing.onpointermove=e=>{
      if(autoPan){autoPan.dx=e.clientX-autoPan.x;autoPan.dy=e.clientY-autoPan.y;return;}
      if(drag?.id!==e.pointerId)return;
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
      if(!drag.active&&Math.hypot(dx,dy)<4)return;
      if(!drag.active){
        clearTimeout(drag.hold);
        drag.active=true;drawing.setPointerCapture(e.pointerId);
        if(drag.box){drag.mark=host.ownerDocument.createElement('div');drag.mark.className='ot-marquee';drawing.append(drag.mark);}
        else drawing.classList.add('ot-grabbing');
      }
      if(drag.box){
        const bounds=drawing.getBoundingClientRect();
        Object.assign(drag.mark.style,{left:Math.min(e.clientX,drag.x)-bounds.left+'px',top:Math.min(e.clientY,drag.y)-bounds.top+'px',width:Math.abs(dx)+'px',height:Math.abs(dy)+'px'});
      }else{
        panBy(drag.lastX-e.clientX,drag.lastY-e.clientY);
        drag.lastX=e.clientX;drag.lastY=e.clientY;
      }
    };
    function finish(e,apply){
      if(drag?.id!==e.pointerId)return;
      const d=drag;drag=null;suppress=d.active;
      clearTimeout(d.hold);drawing.classList.remove('ot-grabbing','ot-box-drag');
      d.mark?.remove();
      if(drawing.hasPointerCapture(e.pointerId))drawing.releasePointerCapture(e.pointerId);
      if(apply&&d.button===1&&!d.active&&controls.pan)startAutoPan(e.clientX,e.clientY);
      if(apply&&d.box&&Math.abs(e.clientX-d.x)>=6&&Math.abs(e.clientY-d.y)>=6){
        const a=point(d.x,d.y),b=point(e.clientX,e.clientY);
        setCamera(svg,{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.max(extent.width/400,Math.abs(b.x-a.x)),height:Math.max(extent.height/400,Math.abs(b.y-a.y))},'Box zoom',d.gesture);
      }
    }
    drawing.onpointerup=e=>finish(e,true);
    drawing.onpointercancel=drawing.onlostpointercapture=e=>finish(e,false);
    drawing.onblur=stopAutoPan;
    drawing.onpointerleave=e=>{stopAutoPan();if(!drag?.active&&!drawing.hasPointerCapture(e.pointerId))finish(e,false);};
    drawing.addEventListener('click',e=>{if(suppress){suppress=false;e.stopPropagation();e.preventDefault();}},true);
    drawing.onauxclick=e=>{if(e.button===1)e.preventDefault();};
    drawing.onkeydown=e=>{
      if(autoPan){stopAutoPan();if(e.key==='Escape'){e.preventDefault();return;}}
      if(e.target!==drawing)return;
      const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
      if(delta&&controls.pan){e.preventDefault();setCamera(svg,{...camera,x:camera.x+delta[0]*camera.width*.1,y:camera.y+delta[1]*camera.height*.1},'Pan');}
    };
  }
  function toggleWindow(){
    const control=host.querySelector('[data-pop]');
    if(pop&&!pop.closed){pop.close();return;}
    if(host.classList.contains('ot-expanded')){host.classList.remove('ot-expanded');control.textContent='Pop out';return;}
    const w=window.open('','_blank','popup,width=1380,height=900,resizable=yes');
    if(!w){host.classList.add('ot-expanded');control.textContent='Return';return;}
    pop=w;
    const doc=w.document;doc.title='Trainer · Outage Manager';doc.body.className='ot-window';
    doc.addEventListener('keydown',historyShortcut);
    for(const style of document.querySelectorAll('link[rel=stylesheet],style')){
      const copy=style.cloneNode(true);if(style.href)copy.href=style.href;doc.head.append(copy);
    }
    placeholder=document.createElement('div');
    placeholder.innerHTML='<p>Trainer is open in its own window.</p>'+button('Bring back Trainer','');
    host.replaceWith(placeholder);doc.body.append(host);control.textContent='Return';
    placeholder.querySelector('button').onclick=()=>w.close();
    function restore(){
      if(pop!==w)return;pop=null;
      doc.removeEventListener('keydown',historyShortcut);
      window.removeEventListener('pagehide',closeChild);
      if(placeholder.isConnected){if(dlg.open)closeFace();placeholder.replaceWith(host);control.textContent='Pop out';control.focus();}
      else host.remove();
      placeholder=null;
    }
    function closeChild(){w.close();}
    window.addEventListener('pagehide',closeChild,{once:true});
    w.addEventListener('pagehide',restore,{once:true});
    control.focus();
  }
  function changeStation(next){
    const before={station,camera};
    station=next;board(true);
    if(before.camera&&camera&&before.station!==station){
      remember('view','Station view',before,{station,camera});historyControls();
    }
  }
  function addLineJumps(svg,frame){
    const bounds=frame.getBBox();
    const outgoing=station==='CTS';
    const names={IS:'Island Falls',TF:'Twin Falls',IR:'Iroquois Falls'};
    for(const [prefix,name] of Object.entries(names)){
      if(!outgoing&&station!==name)continue;
      for(const number of [1,2]){
        const id=prefix+'-LINE'+number;
        const paths=svg.querySelectorAll('path[transform][data-line="'+id+'"]');
        const path=paths[outgoing?0:1];
        if(!path)continue;
        const point=path.getPointAtLength(outgoing?0:path.getTotalLength());
        const x=point.matrixTransform(path.transform.baseVal.consolidate().matrix).x;
        const y=outgoing?bounds.y+bounds.height:bounds.y;
        const target=outgoing?name:'CTS';
        const g=svg.ownerDocument.createElementNS(svg.namespaceURI,'g');
        g.setAttribute('transform','translate('+x+' '+y+')');
        g.setAttribute('role','button');g.setAttribute('tabindex','0');
        g.dataset.jump=target;
        const label=id+' to '+target;
        g.setAttribute('aria-label',label);
        g.innerHTML='<title>'+html(label)+'</title><circle r="20" fill="#142632" stroke="#708a96"/><path transform="rotate('+(outgoing?0:180)+')" d="M0 -9 V9 M-7 2 L0 9 L7 2" fill="none" stroke="#c4d9df" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>';
        svg.append(g);
      }
    }
  }
  let lastProbe;
  function probe(id,node=false){
    const bar=view.querySelector('.ot-probe'),d=node?null:devices.get(id),m=d&&reading?.meters[id];
    const n=d?d.terminals[0]?.nodeId:nodes.has(id)?id:null;
    if(!bar||!n)return;
    lastProbe={station,id,node};
    const b=reading?.buses[n],src=d&&(d===grid||d.type==='generator')?sourceMeter(d):null;
    const pq=src?src.pq:m?m.from:b?.injection;
    const label=src?src.state:m?(engine.contact(d)?positionText(d)+' · ':'')+'From '+n:stateName(b)+' · Net';
    bar.innerHTML='<strong>'+html(id)+' · '+html(label)+'</strong><span>'+voltageText(b)+'</span><span>'+
      fmt(pq?.[0],3)+' MW · '+fmt(pq?.[1],3)+' Mvar · '+fmt(amperes(pq,b),1)+' A</span>';
  }
  function board(resetView=false){
    if(resetView)camera=null;
    const activeIds=new Set(model.layouts[station]?.positions.filter(([kind])=>kind==='branch').map(([,id])=>id));
    view.innerHTML='<div class="ot-tools"><select aria-label="Station">'+['',...stations].map(s=>'<option value="'+s+'" '+(s===station?'selected':'')+'>'+(s||'Complex overview')+'</option>').join('')+'</select>'+
      '<select aria-label="Device picker"></select><span class="ot-lens">'+
      button('−','data-scale="0.75" aria-label="Zoom out"')+button('+','data-scale="1.333333" aria-label="Zoom in"')+button('Fit','data-fit title="Fit drawing"')+'</span></div>'+
      '<div class="ot-drawing" tabindex="0" aria-label="Station drawing"></div>'+
      '<div class="ot-probe" aria-label="Simulated readings" title="Point to or focus equipment for readings. Select it to inspect all terminals."></div>';
    const picker=view.querySelector('[aria-label="Device picker"]');
    view.querySelector('[aria-label="Station"]').onchange=e=>changeStation(e.target.value);
    const drawing=view.querySelector('.ot-drawing');drawing.innerHTML=artwork||'<p>Loading drawing…</p>';
    const svg=drawing.querySelector('svg');
    if(svg){
      const frame=svg.querySelector('[data-station-frame="'+station+'"]');
      if(frame){
        let {x,y,width,height}=frame.getBBox(),right=x+width,bottom=y+height;
        for(const g of svg.querySelectorAll('[data-station]')){
          if(g.dataset.station!==station){g.remove();continue;}
          activeIds.add(model.drawingBindings[g.dataset.device]);
          const bounds=g.getBBox(),matrix=g.transform.baseVal.consolidate().matrix;
          const a=new DOMPoint(bounds.x,bounds.y).matrixTransform(matrix);
          const b=new DOMPoint(bounds.x+bounds.width,bounds.y+bounds.height).matrixTransform(matrix);
          x=Math.min(x,a.x);y=Math.min(y,a.y);right=Math.max(right,b.x);bottom=Math.max(bottom,b.y);
        }
        const pad=Math.max(30,Math.min(right-x,bottom-y)*.05);
        svg.setAttribute('viewBox',[x-pad,y-pad,right-x+2*pad,bottom-y+2*pad].join(' '));
        svg.setAttribute('width',right-x+30);svg.setAttribute('height',bottom-y+30);
        svg.querySelectorAll('[data-jump]').forEach(g=>g.remove());
        addLineJumps(svg,frame);
      }
      const {x,y,width,height}=svg.viewBox.baseVal;extent={x,y,width,height};
      if(frame){
        const ns=svg.namespaceURI,doc=svg.ownerDocument;
        const group=doc.createElementNS(ns,'g'),clip=doc.createElementNS(ns,'clipPath'),rect=doc.createElementNS(ns,'rect');
        for(const [key,value] of Object.entries(extent))rect.setAttribute(key,value);
        clip.id='ot-station-clip';clip.append(rect);group.setAttribute('clip-path','url(#ot-station-clip)');
        group.append(...Array.from(svg.childNodes));svg.append(clip,group);

      }
      setCamera(svg,camera||extent);wireViewport(drawing,svg);
    }
    picker.innerHTML='<option value="">Select device…</option>'+[...devices.values()].filter(d=>(d.terminals.length||d.controlBlocked)&&(!station||activeIds.has(d.equipmentId))).map(d=>'<option value="'+html(d.equipmentId)+'">'+html(faceLabel(d))+'</option>').join('');
    host.querySelector('.ot-strip').innerHTML=busNames.map(meterState).join('');
    indicate();
    const defaultMeter={'Island Falls':'IS-B1','Twin Falls':'TF-B1','Iroquois Falls':'IR-B1'}[station]||grid.equipmentId;
    if(!resetView&&lastProbe?.station===station)probe(lastProbe.id,lastProbe.node);
    else probe(defaultMeter);
    const showReading=e=>{
      const g=e.target.closest('[data-model-device],[data-device],[data-inspect-node]');
      if(g)probe(g.dataset.modelDevice||model.drawingBindings[g.dataset.device]||g.dataset.inspectNode,Boolean(g.dataset.inspectNode));
    };
    drawing.addEventListener('pointerover',showReading);
    drawing.addEventListener('focusin',showReading);
    picker.onchange=e=>{if(picker.value){probe(picker.value);showFace(picker.value,picker);}picker.value='';};
  }
  function instructor(){
    const previousTarget=view.querySelector('.ot-settings [name=target]')?.value;
    view.innerHTML='<h2>Instructor settings</h2><p>Source voltage sets the upstream voltage. Each line’s impedance and its loading determine the receiving voltage.</p>'+
      '<form class="ot-settings"><label>Equipment or load point<select name="target">'+
      [grid,...units,...model.equipment.filter(d=>d.type==='line')].map(d=>'<option value="d:'+html(d.equipmentId)+'">'+html(faceLabel(d))+'</option>').join('')+
      model.nodes.map(n=>'<option value="n:'+n.nodeId+'">'+n.nodeId+' · bus demand</option>').join('')+'</select></label><div class="ot-fields"></div><button class="primary">Apply settings</button> <output role="status"></output></form>'+
      '<details><summary>Model and measurement basis</summary><p>Balanced three-phase AC steady state, fixed nominal transformer ratios, constant-power loads and series R + jX on a '+model.assumptions.baseMVA+' MVA base. No line charging or transient model. The source fixture supplies reactance only, so resistance starts at zero. The grid holds 60 Hz and connected units follow dispatch. After loss of the last grid feed, positive MW demand is required. One unit sets island voltage. Units share changes from dispatch by governor droop (MW) and reactive capability (Mvar), including losses. Frequency is the steady-state droop estimate.</p><p>Reverse power or excess MW, Mvar or MVA trips the affected unit. An island trips if voltage fails to converge, leaves 0.90–1.10 pu or frequency leaves 57.5–62.5 Hz. These are illustrative training limits. Relay timing and actual plant settings are outside this model.</p><p>A trip opens 52G. Restore an energized bus and explicitly close 52G to return a ready, synchronized unit to service. Instructor holds and release times still apply. Transformer taps stay fixed. Initial demand is zero where the source supplies no load.</p><p>'+html(model.fidelity.limitations.map(note=>note.split('; simulation only')[0]).join(' '))+'</p></details>';
    view.insertAdjacentHTML('beforeend','<section class="ot-saved"><h3>Practice setup</h3>'+button('Save setup file','data-save')+'<label>Start from setup file <input type="file" accept=".json,application/json" data-load></label><output role="status"></output></section>');
    const setup=view.querySelector('.ot-saved'),status=setup.querySelector('output');
    setup.querySelector('[data-save]').onclick=()=>{
      if(moving){status.textContent='Wait for the returned indication before saving.';return;}
      const content=JSON.stringify({version:1,modelId:model.modelId,revision:model.revision,setup:run},null,2);
      const url=URL.createObjectURL(new Blob([content],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download='outage-trainer-setup.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    setup.querySelector('[data-load]').onchange=async e=>{
      try{
        const file=e.target.files[0];if(!file)return;
        if(file.size>100000)throw Error('Setup file is too large.');
        const saved=JSON.parse(await file.text());
        if(!view.isConnected||!setup.isConnected)return;
        if(moving)throw Error('Wait for the returned indication before restarting.');
        loadSetup(saved);paint();view.querySelector('.ot-saved output').textContent='New session started.';
      }catch(error){status.textContent=error.message;}
      e.target.value='';
    };
    const form=view.querySelector('form'),target=form.elements.target,f=form.querySelector('.ot-fields');
    function fields(){
      const [kind,id]=target.value.split(':'),s=run.electrical,d=devices.get(id);
      form.querySelector('output').textContent='';
      if(kind==='n')f.innerHTML=numberField('p','Load (MW)',s.load[id][0],0,1000)+numberField('q','Load (Mvar)',s.load[id][1],-500,500);
      else if(d.type==='line')f.innerHTML=numberField('r','Resistance (pu)',s.lines[id][0],0,5)+numberField('x','Reactance (pu)',s.lines[id][1],0.00001,5);
      else {
        const base=nodes.get(d.terminals[0].nodeId).nominalKVLL;
        f.innerHTML=numberField('kv',d.type==='generator'?'Island reference (kV)':'Source voltage (kV)',s.kv[id],base*0.75,base*1.25)+
          (d.type==='generator'?numberField('p','Dispatch (MW)',s.generation[id][0],0,d.parameters.ratedMW)+numberField('q','Dispatch (Mvar)',s.generation[id][1],-d.parameters.maxMvar,d.parameters.maxMvar)+
          numberField('delay','Release at session second',run.delay[id]||0,0,86400)+'<label><input type="checkbox" name="hold" '+(run.hold[id]?'checked':'')+'> Hold next generator close</label>':'');
      }
    }
    if(previousTarget)target.value=previousTarget;
    target.onchange=fields;fields();
    form.onsubmit=e=>{
      e.preventDefault();const [kind,id]=target.value.split(':'),d=devices.get(id),next=structuredClone(run),s=next.electrical;
      const val=k=>form.elements[k].valueAsNumber;
      if(kind==='n')s.load[id]=[val('p'),val('q')];
      else if(d.type==='line')s.lines[id]=[val('r'),val('x')];
      else {s.kv[id]=val('kv');if(d.type==='generator'){
        s.generation[id]=[val('p'),val('q')];
        if(val('delay')!==(next.delay[id]??0))next.delay[id]=val('delay');
        if(form.elements.hold.checked!==Boolean(next.hold[id]))next.hold[id]=form.elements.hold.checked;
      }}
      try{
        if(moving)throw Error('Wait for the returned indication.');
        const result=engine.solve(model,s);
        next.electrical=result.electrical;
        if(JSON.stringify(run)!==JSON.stringify(next)){
          remember('model',id+' settings',run,next);historyControls();
        }
        const previous=reading;
        reading=result;run=next;solveError='';host.querySelector('.ot-error').textContent='';
        host.querySelector('.ot-strip').innerHTML=busNames.map(meterState).join('');
        if(dlg.open)drawFace();
        log(id+' · instructor updated '+Array.from(new FormData(form)).filter(([k])=>k!=='target').map(([k,v])=>k+'='+v).join(', '));form.querySelector('output').textContent='Applied';
        const events=unitEvents(previous,result);
        if(events)form.querySelector('output').textContent+=' · '+events;
      }
      catch(err){form.querySelector('output').textContent=err.message+' Inputs were not applied.';}
    };
  }
  function paint(){
    if(!host.isConnected)return;
    historyControls();
    host.querySelector('.ot-error').textContent=solveError;
    nav.value=tab;host.dataset.view=tab;host.querySelector('.ot-strip').innerHTML=busNames.map(meterState).join('');
    if(tab==='One-line')board();
    if(tab==='Metering')view.innerHTML=renderMeters();
    if(tab==='Connections'){
      const previous=view.querySelector('.ot-network');
      const scroll=previous?[previous.scrollLeft,previous.scrollTop]:[0,0];
      view.innerHTML=connections(area);
      view.querySelector('.ot-network').scrollTo(...scroll);
      view.querySelector('select').onchange=e=>{area=e.target.value;view.querySelector('.ot-network').scrollTo(0,0);paint();};
    }
    if(tab==='Instructor')instructor();
    if(tab==='Switching log')view.innerHTML='<h2>Switching log</h2>'+(journal.length?table(['Elapsed (s)','Event'],journal.map(e=>row([fmt(e.at,1),html(e.message)])).join('')):'<p>No commands recorded in this practice session.</p>');
    if(dlg.open)drawFace();
  }
  renderCurrent=paint;
  host.onclick=e=>{
    const b=e.target.closest('button,[data-device],[data-model-device],[data-jump],[data-inspect-node]');if(!b)return;
    if(b.dataset.history){stepHistory(b.dataset.history==='redo');return;}
    if(b.dataset.inspectNode){showBus(b.dataset.inspectNode,b);return;}
    if(b.hasAttribute('data-jump')){
      changeStation(b.dataset.jump);view.querySelector('[aria-label="Station"]').focus({preventScroll:true});return;
    }
    if(b.dataset.modelDevice){showFace(b.dataset.modelDevice,b);return;}
    if(b.hasAttribute('data-pop')){toggleWindow();return;}
    const svg=view.querySelector('.ot-drawing svg');
    if(b.dataset.scale&&svg&&controls.zoom){zoomAt(svg,Number(b.dataset.scale));return;}
    if(b.hasAttribute('data-fit')&&svg){setCamera(svg,extent,'Fit drawing');return;}
    if(b.hasAttribute('data-device')){showFace(b.closest('svg')?model.drawingBindings[b.dataset.device]:b.dataset.device,b);return;}
    if(b.hasAttribute('data-dismiss')){
      closeFace();
    }
    if(b.hasAttribute('data-command')){pending=Boolean(Number(b.dataset.command));drawFace();}
    if(b.hasAttribute('data-no')){pending=null;drawFace();face.querySelector('[data-command]:enabled')?.focus();}
    if(b.hasAttribute('data-yes') && pending!==null){pulse(selected,pending);pending=null;paint();}
  };
  host.onkeydown=e=>{
    if(e.key==='Escape'&&!dlg.open){
      const menu=host.querySelector('.ot-head details[open]');
      if(menu){menu.open=false;menu.querySelector('summary').focus();return;}
    }
    if(e.target.matches('svg [data-jump],svg [data-inspect-node],svg [data-model-device]')&&['Enter',' '].includes(e.key)){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));return;}
    const g=e.target.closest('svg g[data-device],svg g[data-model-device]');
    if(g&&['Enter',' '].includes(e.key)){e.preventDefault();showFace(g.dataset.modelDevice||model.drawingBindings[g.dataset.device],g);}
  };
  dlg.oncancel=e=>{e.preventDefault();if(pending!==null){pending=null;drawFace();}else closeFace();};
  // Availability can change while a faceplate is open, even without a switch operation.
  const clock=host.querySelector('.ot-clock');
  const tick=()=>{clock.textContent=new Date(Math.floor(time())*1000).toISOString().slice(11,19);if(dlg.open&&pending===null&&selected?.parameters.generatorRef){
    const close=face.querySelector('[data-command="1"]');if(close&&close.disabled!==Boolean(run.electrical.closed[selected.equipmentId]||blocked(selected,true)))drawFace();
  }};
  const fitHeight=()=>{
    if(host.ownerDocument===document){
      const top=host.getBoundingClientRect().top+window.scrollY;
      host.style.setProperty('--ot-offset',Math.max(0,top+6)+'px');
    }
  };
  const resize=new ResizeObserver(fitHeight);
  resize.observe(document.documentElement);
  const rail=document.querySelector('.rail');if(rail)resize.observe(rail);
  fitHeight();
  tick();const timer=setInterval(()=>{if(pop && !placeholder?.isConnected){pop.close();}if(!host.isConnected){clearInterval(timer);resize.disconnect();document.removeEventListener('keydown',historyShortcut);if(renderCurrent===paint)renderCurrent=null;return;}tick();},500);
  paint();
  if(!artwork){
    try{
      const r=await fetch(new URL('./outage-trainer-assets/station.svg',import.meta.url));if(!r.ok)throw Error('Drawing unavailable');
      const doc=new DOMParser().parseFromString(await r.text(),'image/svg+xml');
      if(doc.documentElement.localName!=='svg'||doc.querySelector('script,foreignObject,parsererror'))throw Error('Drawing unavailable');
      for(const el of doc.querySelectorAll('*'))for(const a of [...el.attributes])if(/^on/i.test(a.name)||a.localName==='href')el.removeAttributeNode(a);
      artwork=doc.documentElement.outerHTML;
    }catch{artwork='<p>Drawing unavailable. Use the device picker or Connections view.</p>';}
    if(host.isConnected&&tab==='One-line')board();
  }
}
