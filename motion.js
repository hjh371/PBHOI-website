import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';

const BASE='assets/motion/';
const loaded=new Map();
async function json(url){const r=await fetch(url,{cache:'no-cache'});if(!r.ok)throw Error(`Could not load ${url}`);return r.json();}
async function array(d){
  const r=await fetch(BASE+d.url,{cache:'no-cache'});if(!r.ok)throw Error(`Could not load ${d.url} (${r.status})`);
  const raw=await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const values=d.dtype.includes('u')?new Uint32Array(raw):new Float32Array(raw);
  if(values.length!==d.shape.reduce((a,b)=>a*b,1))throw Error(`Invalid array size for ${d.url}`);
  return {...d,values};
}
async function loadMethod(url){
  if(!loaded.has(url))loaded.set(url,(async()=>{
    const d=await json(BASE+url);
    d.meshes=await Promise.all(d.meshes.map(async m=>({...m,positions:await array(m.positions),faces:await array(m.faces)})));
    if(d.forces)d.forces={...d.forces,points:await array(d.forces.points),vectors:await array(d.forces.vectors)};
    if(d.contact)d.contact={rest:await array(d.contact.rest),pressure:await array(d.contact.pressure)};
    if(d.deformation)d.deformation={...d.deformation,reference:await array(d.deformation.reference)};
    return d;
  })().catch(e=>{loaded.delete(url);throw e;}));
  return loaded.get(url);
}
function dispose(group){group.traverse(o=>{o.geometry?.dispose();if(o.material)(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>m.dispose());if(o.isInstancedMesh)o.dispose();});group.clear();}
function mat(color){return new THREE.MeshStandardMaterial({color,roughness:.62,metalness:0,side:THREE.DoubleSide});}
const cmap=['#eff1f3','#ffe8a1','#ffd34d','#ff9d35','#ff6745','#7d1945'].map(c=>new THREE.Color(c));
const stops=[0,.10617295,.28312788,.51316928,.70781969,1];
function pressureColor(p,out){const t=Math.min(1,Math.log1p(Math.max(0,p)/.5)/Math.log1p(400));let k=1;while(k<5&&stops[k]<t)k++;return out.copy(cmap[k-1]).lerp(cmap[k],(t-stops[k-1])/(stops[k]-stops[k-1]));}

class ScenePanel{
  constructor(parent,label,onChange){
    this.element=document.createElement('figure');this.element.className='model-panel';
    this.heading=document.createElement('figcaption');this.element.append(this.heading);
    this.stage=document.createElement('div');this.stage.className='model-stage';this.element.append(this.stage);parent.append(this.element);
    this.renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,1.75));this.renderer.setClearColor(0xffffff,1);this.renderer.outputColorSpace=THREE.SRGBColorSpace;this.renderer.toneMapping=THREE.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1;
    this.stage.append(this.renderer.domElement);this.renderer.domElement.tabIndex=0;
    this.renderer.domElement.setAttribute('aria-label','3D reconstruction. Drag to rotate, scroll to zoom.');
    this.scene=new THREE.Scene();this.root=new THREE.Group();this.root.rotation.x=Math.PI;this.scene.add(this.root);
    this.scene.add(new THREE.HemisphereLight(0xffffff,0xc3cec9,1.8));
    for(const [p,power] of [[[-2,3,4],2.4],[[3,1,2],1],[[0,2,-3],1.3]]){const l=new THREE.DirectionalLight(0xffffff,power);l.position.set(...p);this.scene.add(l);}
    this.camera=new THREE.OrthographicCamera(-1,1,1,-1,.001,100);
    this.controls=new OrbitControls(this.camera,this.renderer.domElement);this.controls.enableDamping=false;this.controls.rotateSpeed=.65;this.controls.zoomSpeed=.8;this.controls.minZoom=.25;this.controls.maxZoom=6;
    this.controls.addEventListener('change',()=>{this.draw();onChange(this);});
    this.renderer.domElement.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();const o=this.camera.position.clone().sub(this.controls.target),axis=e.key==='ArrowLeft'||e.key==='ArrowRight'?this.camera.up.clone():new THREE.Vector3(1,0,0).applyQuaternion(this.camera.quaternion);o.applyAxisAngle(axis,['ArrowLeft','ArrowUp'].includes(e.key)?.12:-.12);this.camera.position.copy(this.controls.target).add(o);this.controls.update();});
    this.center=new THREE.Vector3();this.half=.15;this.meshes=[];this.heading.textContent=label;
  }
  setup(data,label){
    dispose(this.root);this.data=data;this.label=label;this.heading.textContent=label;this.sceneView=null;this.meshes=[];this.pressureMesh=null;this.restSkin=null;this.forceShaft=null;this.forceTip=null;this.restWire=null;this.deformedWire=null;this.traces=[];
    for(const item of data.meshes){
      const geometry=new THREE.BufferGeometry();geometry.setIndex(new THREE.BufferAttribute(item.faces.values,1));
      geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(item.positions.shape[1]*3),3).setUsage(THREE.DynamicDrawUsage));
      const object=new THREE.Mesh(geometry,mat(item.color));this.root.add(object);this.meshes.push({item,object});
      if(item.role==='object'&&item.name.startsWith('ball_')){
        const v=item.positions.values,n=item.positions.shape[1],points=[];
        for(let t=0;t<item.positions.shape[0];t++){const c=new THREE.Vector3();for(let i=0;i<n;i++)c.add(new THREE.Vector3().fromArray(v,(t*n+i)*3));points.push(c.multiplyScalar(1/n));}
        const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:item.color,transparent:true,opacity:.7,toneMapped:false}));this.root.add(line);this.traces.push(line);
      }
    }
    if(data.deformation){
      const object=this.meshes.find(m=>m.item.role==='object'),g=object.object.geometry.clone();
      this.restWire=new THREE.Mesh(g,new THREE.MeshBasicMaterial({color:'#ce9555',wireframe:true,transparent:true,opacity:.65,depthWrite:false}));
      this.deformedWire=new THREE.Mesh(object.object.geometry,new THREE.MeshBasicMaterial({color:'#278e8c',wireframe:true,transparent:true,opacity:.75,depthWrite:false}));
      this.restWire.renderOrder=2;this.deformedWire.renderOrder=1;this.root.add(this.restWire,this.deformedWire);
    }
    if(data.forces){
      const n=data.forces.points.shape[1];
      this.forceShaft=new THREE.InstancedMesh(new THREE.CylinderGeometry(1,1,1,5),new THREE.MeshBasicMaterial({color:'#326bc3',transparent:true,opacity:.75}),n);
      this.forceTip=new THREE.InstancedMesh(new THREE.ConeGeometry(1,1,6),new THREE.MeshBasicMaterial({color:'#326bc3'}),n);
      this.forceShaft.instanceMatrix.setUsage(THREE.DynamicDrawUsage);this.forceTip.instanceMatrix.setUsage(THREE.DynamicDrawUsage);this.forceShaft.frustumCulled=false;this.forceTip.frustumCulled=false;this.root.add(this.forceShaft,this.forceTip);
    }
    if(data.contact){
      const hand=data.meshes.find(m=>m.role==='hand'),g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(data.contact.rest.values,3));g.setIndex(new THREE.BufferAttribute(hand.faces.values,1));g.computeVertexNormals();
      const skin=mat('#ced4d1');skin.transparent=true;skin.opacity=.45;skin.depthWrite=false;this.restSkin=new THREE.Mesh(g,skin);this.root.add(this.restSkin);
      const layer=g.toNonIndexed();layer.setAttribute('color',new THREE.BufferAttribute(new Float32Array(layer.attributes.position.count*4),4));
      this.pressureMesh=new THREE.Mesh(layer,new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,side:THREE.DoubleSide,depthWrite:false,depthTest:false}));this.pressureMesh.renderOrder=20;this.root.add(this.pressureMesh);
    }
  }
  bounds(mode,frame=null){
    const box=new THREE.Box3(),p=new THREE.Vector3();
    if(mode==='contact'&&this.data.contact){const v=this.data.contact.rest.values;for(let i=0;i<v.length;i+=3)box.expandByPoint(p.set(v[i],-v[i+1],-v[i+2]));}
    else for(const {item} of this.meshes){if(mode==='deformation'&&item.role!=='object')continue;const v=item.positions.values,stride=item.positions.shape[1]*3,start=frame===null?0:(item.positions.shape[0]===1?0:frame)*stride,end=frame===null?v.length:start+stride;for(let i=start;i<end;i+=3)box.expandByPoint(p.set(v[i],-v[i+1],-v[i+2]));}
    if(mode==='deformation'&&this.data.deformation){const a=this.data.deformation.reference,stride=a.shape[1]*3,start=frame===null?0:frame*stride,end=frame===null?a.values.length:start+stride;for(let i=start;i<end;i+=3)box.expandByPoint(p.set(a.values[i],-a.values[i+1],-a.values[i+2]));}
    if(mode==='forces'&&this.data.forces){const f=this.data.forces,n=f.points.shape[1],start=frame===null?0:frame*n*3,end=frame===null?f.points.values.length:start+n*3;for(let i=start;i<end;i+=3){if(Math.hypot(...f.vectors.values.subarray(i,i+3))<1e-8)continue;p.set(f.points.values[i]+f.gain*f.vectors.values[i],-f.points.values[i+1]-f.gain*f.vectors.values[i+1],-f.points.values[i+2]-f.gain*f.vectors.values[i+2]);box.expandByPoint(p);}}
    this.box=box;this.center.copy(box.getCenter(new THREE.Vector3()));return box.getSize(new THREE.Vector3());
  }
  fit(half){this.half=half;this.camera.position.copy(this.center).add(new THREE.Vector3(0,0,3));this.camera.up.set(0,1,0);this.camera.zoom=1;this.controls.target.copy(this.center);this.controls.update();this.resize();}
  resize(){const w=this.stage.clientWidth,h=this.stage.clientHeight;if(!w||!h)return;this.renderer.setSize(w,h,false);this.camera.top=this.half;this.camera.bottom=-this.half;this.camera.left=-this.half*w/h;this.camera.right=-this.camera.left;this.camera.updateProjectionMatrix();this.draw();}
  update(index,mode,hands,trajectories){
    this.heading.textContent=this.label+(mode==='forces'?' · dense forces':mode==='contact'?' · hand contact pressure':mode==='deformation'?' · object deformation':'');
    for(const {item,object} of this.meshes){
      const stride=item.positions.shape[1]*3,t=item.positions.shape[0]===1?0:index;
      object.geometry.attributes.position.array.set(item.positions.values.subarray(t*stride,(t+1)*stride));object.geometry.attributes.position.needsUpdate=true;object.geometry.computeVertexNormals();object.geometry.computeBoundingSphere();
      object.visible=mode!=='contact'&&(mode!=='deformation'||item.role==='object')&&(item.role!=='hand'||hands);
      const m=object.material;m.color.set(mode==='deformation'?'#abd1cc':item.color);m.wireframe=mode==='wireframe'&&item.role==='object';m.transparent=['forces','deformation'].includes(mode);m.opacity=mode==='deformation'?.35:mode==='forces'?(item.role==='hand'?.48:.4):1;m.depthWrite=!m.transparent;
    }
    if(this.restWire){
      this.restWire.visible=this.deformedWire.visible=mode==='deformation';
      if(mode==='deformation'){const a=this.data.deformation.reference,stride=a.shape[1]*3,g=this.restWire.geometry;g.attributes.position.array.set(a.values.subarray(index*stride,(index+1)*stride));g.attributes.position.needsUpdate=true;g.computeBoundingSphere();}
    }
    this.traces.forEach(l=>l.visible=trajectories&&mode!=='contact');
    if(this.forceShaft){
      this.forceShaft.visible=this.forceTip.visible=mode==='forces';
      if(mode==='forces'){
        const f=this.data.forces,n=f.points.shape[1],tmp=new THREE.Object3D(),up=new THREE.Vector3(0,1,0),dir=new THREE.Vector3(),p=new THREE.Vector3();
        for(let i=0;i<n;i++){
          const off=(index*n+i)*3;dir.fromArray(f.vectors.values,off);let length=dir.length()*f.gain;p.fromArray(f.points.values,off);
          const head=Math.min(length*.27,f.radius*6),radius=length>1e-8?Math.min(f.radius,length*.12):0;dir.normalize();tmp.quaternion.setFromUnitVectors(up,dir.lengthSq()?dir:up);
          tmp.position.copy(p).addScaledVector(dir,(length-head)/2);tmp.scale.set(radius,Math.max(0,length-head),radius);tmp.updateMatrix();this.forceShaft.setMatrixAt(i,tmp.matrix);
          tmp.position.copy(p).addScaledVector(dir,length-head/2);tmp.scale.set(radius*2.7,head,radius*2.7);tmp.updateMatrix();this.forceTip.setMatrixAt(i,tmp.matrix);
        }
        this.forceShaft.instanceMatrix.needsUpdate=true;this.forceTip.instanceMatrix.needsUpdate=true;
      }
    }
    if(this.pressureMesh){
      this.restSkin.visible=this.pressureMesh.visible=mode==='contact';
      if(mode==='contact'){const p=this.data.contact.pressure,attr=this.pressureMesh.geometry.attributes.color,n=attr.count,col=new THREE.Color();for(let j=0;j<n;j++){const v=p.values[index*n+j];pressureColor(v,col);attr.setXYZW(j,col.r,col.g,col.b,Math.min(1,v/.5));}attr.needsUpdate=true;}
    }
    this.draw();
  }
  draw(){this.renderer.render(this.scene,this.camera);}
  destroy(){dispose(this.root);this.controls.dispose();this.renderer.dispose();this.renderer.forceContextLoss();this.element.remove();}
}

class MotionViewer{
  constructor(element,catalog){
    this.el=element;this.catalog=catalog;this.group=element.dataset.group;this.cases=(element.dataset.cases?JSON.parse(element.dataset.cases):catalog.groups[this.group]).map(k=>catalog.cases[k]);
    const requested=new URLSearchParams(location.search).get(this.group);
    this.case=this.cases.find(c=>c.key===requested)||this.cases[0];this.panels=[];this.frame=0;this.mode=this.group==='hero'?'forces':'surface';this.playing=false;this.visible=false;this.ready=false;this.version=0;this.syncing=false;this.started=false;
    this.$=s=>element.querySelector(s);this.compare=['rigid','dexycb','monocular'].includes(this.group);
    this.method=this.group==='dexycb'?'annotation':'init';
    this.$('.motion-choices').replaceChildren(...this.cases.map(c=>{const b=document.createElement('button');b.textContent=c.label;b.dataset.case=c.key;b.setAttribute('aria-pressed',c===this.case);b.onclick=()=>this.load(c);return b;}));
    if(this.cases.length===1)this.$('.motion-choices').hidden=true;
    this.$('.comparison-select').hidden=!this.compare;
    this.$('.comparison-select select').onchange=e=>{this.method=e.target.value;this.load(this.case,false);};
    this.$('.play').onclick=()=>this.playing?this.pause():this.play();
    this.$('.timeline').oninput=e=>{this.pause();this.setFrame(+e.target.value);};
    this.$('.previous').onclick=()=>{this.pause();this.setFrame(this.group==='dexycb'?Math.max(0,this.frame-1):(this.frame-1+this.case.frames.length)%this.case.frames.length);};
    this.$('.next').onclick=()=>{this.pause();this.setFrame(this.group==='dexycb'?Math.min(this.case.frames.length-1,this.frame+1):(this.frame+1)%this.case.frames.length);};
    this.$('.speed').onchange=()=>{if(this.playing)this.play();};
    this.$('.reset').onclick=()=>this.fit();
    this.$('.hands-toggle').onchange=()=>this.update();this.$('.trajectory-toggle').onchange=()=>this.update();
    const follow=document.createElement('label');follow.innerHTML='<input type="checkbox" class="follow-toggle"> Follow';this.$('.view-actions').prepend(follow);this.follow=follow.firstChild;this.follow.checked=false;this.follow.onchange=()=>{this.fit();this.update();};
    this.$('.fullscreen').onclick=()=>document.fullscreenElement?document.exitFullscreen():this.el.requestFullscreen?.();
    this.$('.model-panels').addEventListener('dblclick',()=>this.fit());
    this.el.addEventListener('keydown',e=>{if(e.code==='Space'&&!['INPUT','SELECT','BUTTON'].includes(e.target.tagName)){e.preventDefault();this.playing?this.pause():this.play();}});
    new ResizeObserver(()=>{if(this.ready)this.fit(false);else this.panels.forEach(p=>p.resize());}).observe(this.$('.model-panels'));
    new IntersectionObserver(entries=>{if(entries[0].isIntersecting&&!this.started){this.started=true;this.load(this.case);}},{rootMargin:'400px'}).observe(element);
    new IntersectionObserver(entries=>{this.visible=entries[0].isIntersecting;if(!this.visible)this.pause();else if(this.ready&&this.group==='hero'&&!this.didAuto&&!matchMedia('(prefers-reduced-motion: reduce)').matches){this.didAuto=true;this.play();}},{threshold:.15}).observe(element);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)this.pause();});
  }
  async load(c,reset=true){
    const version=++this.version;this.pause();this.ready=false;this.el.dataset.ready='false';delete this.el.dataset.error;this.$('.play').disabled=true;this.$('.timeline').disabled=true;this.$('.motion-loading').hidden=false;this.$('.motion-loading').textContent='Loading 3D sequence…';this.case=c;
    this.el.querySelectorAll('[data-case]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.case===c.key));
    if(this.compare){
      if(!c.methods[this.method])this.method=Object.keys(c.methods).find(k=>k!=='ours');
      const select=this.$('.comparison-select select');select.replaceChildren(...Object.keys(c.methods).filter(k=>k!=='ours').map(k=>{const opt=document.createElement('option');opt.value=k;opt.textContent=this.group==='monocular'&&k==='init'?'Initialization':this.catalog.labels[k];return opt;}));select.value=this.method;
    }
    try{
      const keys=this.compare?[this.method,'ours']:['ours'];const data=await Promise.all(keys.map(k=>loadMethod(c.methods[k])));if(version!==this.version)return;
      this.methodData=Object.fromEntries(keys.map((key,i)=>[key,data[i]]));
      const ours=this.methodData.ours,modes=[['surface','Reconstruction']];
      if(this.group==='hero'&&reset)this.mode=ours.deformation?'deformation':'forces';
      if(this.group==='hero'&&ours.deformation)modes.push(['deformation','Deformation + contact']);
      if(ours.forces&&!(this.group==='hero'&&c.key==='turtle'))modes.push(['forces',this.group==='hero'&&ours.contact?'Forces + contact':this.compare?'PB-HOI forces':'Forces']);
      if(c.deformable&&this.group!=='hero')modes.push(['wireframe','Wireframe']);
      if(ours.contact&&this.group!=='hero')modes.push(['contact',this.compare?'PB-HOI contact':'Hand contact']);
      if(!modes.some(m=>m[0]===this.mode))this.mode='surface';
      this.setupPanels();
      this.$('.motion-modes').replaceChildren(...modes.map(([key,label])=>{const b=document.createElement('button');b.textContent=label;b.dataset.mode=key;b.setAttribute('aria-pressed',this.mode===key);b.onclick=()=>this.changeMode(key);return b;}));
      this.$('.trajectory-option').hidden=!c.trajectories;
      if(reset)this.$('.trajectory-toggle').checked=!!c.trajectories;
      this.frame=reset?(c.start_frame||0):Math.min(this.frame,c.frames.length-1);this.ready=true;this.$('.timeline').max=c.frames.length-1;this.$('.timeline').disabled=false;this.$('.play').disabled=false;this.$('.motion-loading').hidden=true;
      this.el.dataset.ready='true';this.el.dataset.case=c.key;this.el.dataset.frames=c.frames.length;
      this.update();this.fit();
      this.images=c.rgb.map(url=>{const image=new Image();image.src=BASE+url;return image;});
      if(this.group==='hero'&&this.visible&&!this.didAuto&&!matchMedia('(prefers-reduced-motion: reduce)').matches){this.didAuto=true;this.play();}
    }catch(e){if(version!==this.version)return;console.error(e);this.$('.motion-loading').textContent='Could not load this sequence. Select an example to retry.';this.el.dataset.error=e.message;}
  }
  setupPanels(){
    let layout;
    if(this.group==='hero'&&this.mode==='deformation')layout=[['ours','deformation'],['ours','contact']];
    else if(this.group==='hero'&&this.mode==='forces'&&this.methodData.ours.contact)layout=[['ours','forces'],['ours','contact']];
    else if(['forces','contact'].includes(this.mode))layout=[['ours','surface'],['ours',this.mode]];
    else layout=this.compare?[[this.method,'surface'],['ours','surface']]:[['ours',this.mode]];
    while(this.panels.length>layout.length)this.panels.pop().destroy();
    for(let i=0;i<layout.length;i++){
      const [key,mode]=layout[i],data=this.methodData[key],label=this.group==='monocular'&&key==='init'?'Initialization':this.catalog.labels[key]||key;
      if(!this.panels[i])this.panels.push(new ScenePanel(this.$('.model-panels'),'',panel=>this.synchronize(panel)));
      const panel=this.panels[i];
      if(panel.data!==data)panel.setup(data,label);
      panel.key=key;panel.viewMode=mode;
    }
    this.$('.model-panels').dataset.count=layout.length;
    this.$('.comparison-select').hidden=!this.compare||['forces','contact'].includes(this.mode);
  }
  panelMode(panel){return panel.viewMode;}
  changeMode(mode){
    if(mode===this.mode||!this.ready)return;
    const reference=this.panels.find(p=>p.key==='ours'&&p.viewMode!=='contact')||this.panels.find(p=>p.viewMode!=='contact');
    const view=reference?{offset:reference.camera.position.clone().sub(reference.controls.target),pan:reference.controls.target.clone().sub(reference.center),up:reference.camera.up.clone(),zoom:reference.camera.zoom}:null;
    this.syncing=true;this.mode=mode;
    this.$('.motion-modes').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.mode===mode));
    this.setupPanels();this.fit();this.syncing=true;
    if(view)for(const p of this.panels)if(p.viewMode!=='contact'){
      p.controls.target.copy(p.center).add(view.pan);p.camera.position.copy(p.controls.target).add(view.offset);p.camera.up.copy(view.up);p.camera.zoom=view.zoom;p.camera.updateProjectionMatrix();p.controls.update();
    }
    this.syncing=false;this.update();
  }
  synchronize(origin){
    if(this.syncing||!this.ready)return;this.syncing=true;
    const offset=origin.camera.position.clone().sub(origin.controls.target),pan=origin.controls.target.clone().sub(origin.center);
    for(const panel of this.panels){if(panel===origin||(this.panelMode(panel)==='contact')!==(this.panelMode(origin)==='contact'))continue;panel.controls.target.copy(panel.center).add(pan);panel.camera.position.copy(panel.controls.target).add(offset);panel.camera.up.copy(origin.camera.up);panel.camera.zoom=origin.camera.zoom;panel.camera.updateProjectionMatrix();panel.controls.update();panel.draw();}
    this.syncing=false;
  }
  fit(resetView=true){
    if(!this.ready)return;this.syncing=true;
    const oldCenters=this.panels.map(p=>p.center.clone()),scene=this.panels.filter(p=>this.panelMode(p)!=='contact'),halves=new Map();
    let half=.01;
    if(scene.length>1){
      const box=new THREE.Box3();
      for(const p of scene){p.bounds(this.panelMode(p));box.union(p.box);}
      const s=box.getSize(new THREE.Vector3());
      for(const p of scene){const aspect=p.stage.clientWidth/p.stage.clientHeight;half=Math.max(half,s.y*.58,s.x/(2*aspect)*1.16);}
      if(this.follow.checked){box.makeEmpty();for(const p of scene){p.bounds(this.panelMode(p),this.frame);box.union(p.box);}}
      const center=box.getCenter(new THREE.Vector3());scene.forEach(p=>{p.center.copy(center);halves.set(p,half);});
    }else for(const p of scene){const aspect=p.stage.clientWidth/p.stage.clientHeight,mode=this.panelMode(p);if(this.follow.checked){for(let frame=0;frame<this.case.frames.length;frame++){const s=p.bounds(mode,frame);half=Math.max(half,s.y*.58,s.x/(2*aspect)*1.16);}p.bounds(mode,this.frame);}else{const s=p.bounds(mode);half=Math.max(half,s.y*.58,s.x/(2*aspect)*1.16);}halves.set(p,half);}
    for(const p of this.panels)if(this.panelMode(p)==='contact'){const s=p.bounds('contact'),aspect=p.stage.clientWidth/p.stage.clientHeight;halves.set(p,Math.max(.01,s.y*.58,s.x/(2*aspect)*1.16));}
    this.panels.forEach((p,i)=>{if(resetView)p.fit(halves.get(p));else{const delta=p.center.clone().sub(oldCenters[i]);p.camera.position.add(delta);p.controls.target.add(delta);p.half=halves.get(p);p.controls.update();p.resize();}});this.syncing=false;
  }
  setFrame(i){this.frame=i;this.update();}
  update(){
    if(!this.ready)return;
    if(this.follow.checked){
      this.syncing=true;
      const scene=this.panels.filter(p=>this.panelMode(p)!=='contact');
      if(scene.length>1){
        const old=scene.map(p=>p.center.clone()),box=new THREE.Box3();
        for(const p of scene){p.bounds(this.panelMode(p),this.frame);box.union(p.box);}
        const center=box.getCenter(new THREE.Vector3());
        scene.forEach((p,i)=>{const delta=center.clone().sub(old[i]);p.center.copy(center);p.camera.position.add(delta);p.controls.target.add(delta);p.controls.update();});
      }else for(const p of scene){const old=p.center.clone();p.bounds(this.panelMode(p),this.frame);const delta=p.center.clone().sub(old);p.camera.position.add(delta);p.controls.target.add(delta);p.controls.update();}
      this.syncing=false;
    }
    this.panels.forEach(p=>p.update(this.frame,this.panelMode(p),this.$('.hands-toggle').checked,!!this.case.trajectories&&this.$('.trajectory-toggle').checked));
    const im=this.$('.rgb-panel img');im.src=BASE+this.case.rgb[this.frame];im.alt=`${this.case.label}, input frame ${this.case.frames[this.frame]}`;
    this.$('.timeline').value=this.frame;this.$('.frame-readout').textContent=this.group==='dexycb'?`Frame ${this.case.frames[this.frame]} · ${this.frame+1} / ${this.case.frames.length} · ${this.case.times[this.frame].toFixed(2)} s`:`${this.frame+1} / ${this.case.frames.length} · ${this.case.times[this.frame].toFixed(2)} s`;
    if(!this.playing)this.$('.play').textContent=this.group==='dexycb'&&this.frame===this.case.frames.length-1?'Replay':'Play';
    this.el.dataset.frame=this.frame;this.el.dataset.mode=this.mode;
    let deformationKey=this.$('.deformation-key');
    if(this.panels.some(p=>p.viewMode==='deformation')){if(!deformationKey){deformationKey=document.createElement('div');deformationKey.className='deformation-key';deformationKey.innerHTML='<span class="rest">Rest</span><span class="deformed">Deformed</span>';this.panels[0].element.append(deformationKey);}deformationKey.hidden=false;}else if(deformationKey)deformationKey.hidden=true;
    let legend=this.$('.pressure-key');if(this.panels.some(p=>p.viewMode==='contact')){if(!legend){legend=document.createElement('div');legend.className='pressure-key';legend.innerHTML='<span>Hand contact pressure [kPa]</span><i></i><span>0 <b>200</b></span>';this.$('.model-panels').append(legend);}legend.hidden=false;}else if(legend)legend.hidden=true;
  }
  pause(){this.playing=false;this.$('.play').textContent=this.group==='dexycb'&&this.frame===this.case.frames.length-1?'Replay':'Play';this.el.dataset.playing='false';cancelAnimationFrame(this.raf);}
  play(){
    if(!this.ready)return;cancelAnimationFrame(this.raf);if(this.group==='dexycb'&&this.frame===this.case.frames.length-1)this.setFrame(0);this.playing=true;this.$('.play').textContent='Pause';this.el.dataset.playing='true';this.start=performance.now();this.startTime=this.case.times[this.frame];
    const tick=now=>{if(!this.playing)return;const elapsed=this.startTime+(now-this.start)/1000*Number(this.$('.speed').value);if(this.group==='dexycb'&&elapsed>=this.case.duration){this.setFrame(this.case.frames.length-1);this.pause();return;}const t=elapsed%this.case.duration;let i=0;while(i+1<this.case.times.length&&this.case.times[i+1]<=t)i++;if(i!==this.frame)this.setFrame(i);this.raf=requestAnimationFrame(tick);};this.raf=requestAnimationFrame(tick);
  }
}
export async function mountViewers(){
  try{const catalog=await json(BASE+'index.json');window.pbhoiViewers=[...document.querySelectorAll('.motion-viewer')].map(el=>new MotionViewer(el,catalog));}
  catch(e){console.error(e);document.querySelectorAll('.motion-loading').forEach(el=>el.textContent='The 3D sequences could not be loaded. Please reload.');}
}
