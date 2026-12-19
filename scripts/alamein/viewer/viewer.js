/* global document, devicePixelRatio, ResizeObserver */
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import obstacles from '../../../src/domain/alamein-colliders.json'
import routeCsv from './Engineering_route.csv?raw'

const $ = id => document.getElementById(id)
const frame = $('view')
const enu = (e,n,z) => new T.Vector3(e,z,-n)
const spawn = enu(437.76407,99.96612,0)
const route = routeCsv.trim().split(/\r?\n/).slice(1).map(line=>{
  const [name,e,n,h,yaw]=line.split(',')
  return {name,p:enu(+e,+n,+h+1),floor:+h,yaw:+yaw}
})
const descriptions = {
  campus:['Campus overview','1,240 simplified collision shapes. Select Engineering to locate its entrance and launch point.'],
  building:['Engineering','Locate the yellow launch marker and the recessed entrance. Open Cutaway to inspect the ground floor.'],
  inside:['Ground floor','The slice removes geometry above 3.20 m. The line connects seven study points at 1 m above the nominal floor.']
}
const buttons = [...document.querySelectorAll('[data-view]')]
const scene = new T.Scene()
const cam = new T.OrthographicCamera(-1,1,1,-1,.1,6000)
const canvas = document.createElement('canvas')
const context=canvas.getContext('webgl2',{antialias:true,preserveDrawingBuffer:true})
if(!context){$('error').hidden=false; throw new Error('WebGL 2 unavailable')}
const renderer = new T.WebGLRenderer({canvas,context,antialias:true})
renderer.setClearColor(0x162c3c)
renderer.setPixelRatio(Math.min(devicePixelRatio,1.7))
renderer.shadowMap.enabled=true
renderer.shadowMap.type=T.PCFShadowMap
frame.append(canvas)
const controls=new OrbitControls(cam,canvas)
controls.maxPolarAngle=Math.PI/2-.03
controls.enableDamping=false
controls.minZoom=.2
controls.maxZoom=65
const light=new T.DirectionalLight(0xffedd7,2.55)
light.castShadow=true
light.shadow.mapSize.set(2048,2048)
light.shadow.bias=-.00012
light.shadow.normalBias=.014
scene.add(new T.HemisphereLight(0xe0f4ff,0x688ca3,1.55),light,light.target)
const plane=new T.Mesh(new T.PlaneGeometry(3000,3000),new T.MeshStandardMaterial({color:0x233f52}))
plane.rotation.x=-Math.PI/2
plane.position.y=-.02
plane.receiveShadow=true
scene.add(plane)
const box=new T.BoxGeometry(1,1,1),cyl=new T.CylinderGeometry(.5,.5,1,24)
const solid=new T.MeshStandardMaterial({roughness:.85,side:T.DoubleSide})
const building=b=>['B1','B1_Interior','Engineering_Exhibits'].includes(b.zone)
const dimensions=b=>b.size||[b.radius*2,b.radius*2,b.height]
const sceneBounds=new T.Box3()
const shape=new T.Object3D()
const color=new T.Color()
const groups={}
function buildSet(inside){
  const group=new T.Group()
  for(const kind of ['box','cylinder']){
    const rows=obstacles.filter(o=>o.type===kind && (!inside||building(o)&&o.center[2]-dimensions(o)[2]/2<3.2))
    const mesh=new T.InstancedMesh(kind==='box'?box:cyl,solid,rows.length)
    rows.forEach((o,i)=>{
      const [e,n,z]=o.center,[w,d,h]=dimensions(o)
      const base=z-h*.5,top=inside?Math.min(3.2,z+h*.5):z+h*.5
      shape.position.copy(enu(e,n,(base+top)/2))
      shape.rotation.y=o.yaw||0
      shape.scale.set(w,top-base,d)
      shape.updateMatrix()
      mesh.setMatrixAt(i,shape.matrix)
      const tint=o.zone==='Engineering_Exhibits'?0xff9850:building(o)?(top<=.80?0x417a80:0x67e7c2):
        o.kind==='vehicle'?0xefa054:o.type==='cylinder'?0x85b2a7:/^[NE]\d$/.test(o.zone)?0x7492aa:0xd2e0e3
      mesh.setColorAt(i,color.setHex(tint))
    })
    mesh.castShadow=mesh.receiveShadow=true
    mesh.computeBoundingBox()
    if(!inside) sceneBounds.union(mesh.boundingBox)
    group.add(mesh)
  }
  scene.add(group)
  return group
}
groups.full=buildSet(false)
groups.slice=buildSet(true)
const marks=new T.Group()
scene.add(marks)
const flat=hex=>new T.MeshBasicMaterial({color:hex,side:T.DoubleSide})
const pathMat=flat(0xffe479),pinMat=flat(0xffffff),selected=flat(0xff9135)
const dots=route.map(({p},i)=>{
  const dot=new T.Mesh(new T.SphereGeometry(.29,18,12),pinMat)
  dot.position.copy(p);marks.add(dot)
  if(i){
    const prev=route[i-1].p,dir=p.clone().sub(prev)
    const link=new T.Mesh(new T.CylinderGeometry(.075,.075,dir.length(),10),pathMat)
    link.position.copy(p).lerp(prev,.5)
    link.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),dir.normalize())
    marks.add(link)
  }
  return dot
})
const start=new T.Mesh(new T.RingGeometry(.56,.93,32),pathMat)
start.position.copy(spawn);start.position.y=.08;start.rotation.x=-Math.PI/2;scene.add(start)
const grids=[new T.GridHelper(1800,180,0x446781,0x315367),new T.GridHelper(260,130,0x446781,0x315367)]
grids.forEach(g=>scene.add(g))
grids[1].position.copy(enu(414,110,0))
let mode='campus',station=-1,tags=[],scale=1
function tag(label,p,hot=false){
  const t=document.createElement('div')
  t.className=hot?'tag hot':'tag';t.innerText=label
  frame.append(t);tags.push({p,t})
}
function draw(){
  renderer.render(scene,cam)
  tags.forEach(({t,p})=>{
    const v=p.clone().project(cam)
    const x=(v.x+1)*frame.clientWidth/2,y=(1-v.y)*frame.clientHeight/2-14
    t.hidden=x<38||x>frame.clientWidth-38||y<35||y>frame.clientHeight
    t.style.left=x+'px';t.style.top=y+'px'
  })
}
function fit(){
  const w=frame.clientWidth,h=frame.clientHeight,ratio=w/h
  renderer.setSize(w,h,false)
  const half=Math.max(scale[1],scale[0]/ratio)/2
  Object.assign(cam,{left:-half*ratio,right:half*ratio,top:half,bottom:-half})
  cam.updateProjectionMatrix()
  draw()
}
function setView(next,index=-1){
  mode=next;station=index
  tags.forEach(({t})=>t.remove());tags=[]
  const wide=mode==='campus',inside=mode==='inside'
  groups.full.visible=!inside;groups.slice.visible=marks.visible=inside
  grids[0].visible=wide;grids[1].visible=!wide
  start.scale.setScalar(wide?7:1)
  buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===mode)))
  dots.forEach((d,i)=>{
    d.material=i===station?selected:pinMat
    d.scale.setScalar(i===station?1.6:1)
    $('route').children[i].setAttribute('aria-pressed',String(i===station))
  })
  const [title,desc]=descriptions[mode]
  $('heading').textContent=title
  $('desc').textContent=desc
  $('status').textContent=inside?'B1 · Section at 3.20 m':wide?'28 site records · V8':'B1 · Exterior'
  const focus=route[station]
  const target=wide?sceneBounds.getCenter(new T.Vector3()):inside?enu(414,111,1):enu(415,113,10)
  const offset=wide?new T.Vector3(.58,.98,1.1):inside?new T.Vector3(-.46,2.15,.8):new T.Vector3(1.25,.77,.37)
  cam.position.copy(target).addScaledVector(offset,wide?1100:70)
  controls.target.copy(target);cam.lookAt(target);cam.zoom=1
  cam.updateMatrixWorld(true)
  if(wide){
    const b=sceneBounds.clone().applyMatrix4(cam.matrixWorldInverse)
    scale=[(b.max.x-b.min.x)*1.12,(b.max.y-b.min.y)*1.12]
    tag('B1 · ENGINEERING',enu(410.8,117.3,25),true)
    tag('MEDICAL',enu(216,164,22))
    tag('MOSQUE',enu(167.3,32.4,18))
    tag('WEST GATE',enu(-2,-1.5,5))
  }else if(inside){
    scale=[58,37]
    tag('START',spawn)
    if(focus)tag(String(station+1).padStart(2,'0')+' · '+focus.name.toUpperCase(),focus.p,true)
    else{
      tag('01 · LANDING',route[0].p,true)
      tag('03 · RECEPTION',route[2].p)
      tag('07 · HALL',route[6].p,true)
    }
  }else{
    scale=[72,55]
    tag('B1 · ENGINEERING',enu(412,115,26),true)
    tag('START',spawn)
    tag('ENTRANCE',enu(429.1924,105.1165,.2))
  }
  const p=focus?.p||spawn
  $('info').textContent=(focus?.name||'Spawn')+' · ENU metres'
  $('readout').textContent='E '+p.x.toFixed(2)+'   N '+(-p.z).toFixed(2)+(focus?'   Z '+p.y.toFixed(2):'')
  $('note').textContent=focus?'Marker height is 1 m above the nominal floor. The points are geometric references, not a verified flight.':'The yellow ring marks the launch XY. This is a collision preview, not a live flight or a photorealistic render.'
  const span=wide?720:55
  light.position.copy(target).addScaledVector(new T.Vector3(-.7,1,.5),span*1.4)
  light.target.position.copy(target)
  Object.assign(light.shadow.camera,{left:-span,right:span,bottom:-span,top:span,near:.2,far:span*4})
  light.shadow.camera.updateProjectionMatrix()
  controls.update();fit()
}
route.forEach(({name},i)=>{
  const b=document.createElement('button')
  b.innerHTML='<b>'+String(i+1).padStart(2,'0')+'</b>'+name+'<i>↗</i>'
  b.onclick=()=>setView('inside',i)
  $('route').append(b)
})
buttons.forEach(b=>b.onclick=()=>setView(b.dataset.view))
$('reset').onclick=()=>setView(mode)
setView('campus')
controls.addEventListener('change',draw)
new ResizeObserver(fit).observe(frame)
