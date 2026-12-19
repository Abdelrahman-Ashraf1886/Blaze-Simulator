"""Re-render the V8 engineering facade with two matched camera views. Blender 4.3."""
import bpy
import sys, math, hashlib, time, json, random
from pathlib import Path
from mathutils import Vector
args=sys.argv[sys.argv.index('--')+1:]
out = Path(args[0]).resolve()
out.mkdir(parents=True,exist_ok=True)
mode = args[1] if len(args)>1 else 'both'
assert mode in ('before','after','both')
sc=bpy.data.scenes['ENG7 | Facade']
bpy.context.window.scene=sc
assert sc.camera.name=='ENG7'
sc.render.engine='CYCLES'
sc.cycles.device='CPU'
sc.render.threads_mode='FIXED'
sc.render.threads=4
sc.cycles.seed=31
sc.cycles.use_denoising=False
sc.cycles.samples=36
sc.render.resolution_x=768
sc.render.resolution_y=1024
sc.render.resolution_percentage=100
sc.render.image_settings.file_format='PNG'
def fingerprint():
    return dict(camera=sc.camera.name, matrix_world=[list(v) for v in sc.camera.matrix_world],lens_mm=sc.camera.data.lens, sensor_width_mm=sc.camera.data.sensor_width, resolution=[sc.render.resolution_x,sc.render.resolution_y],samples=sc.cycles.samples,seed=sc.cycles.seed,denoise=sc.cycles.use_denoising,frame=sc.frame_current)
def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()
meta=out/'settings.json'
record=dict(blender=bpy.app.version_string,source=Path(bpy.data.filepath).name,source_sha256=sha(bpy.data.filepath),paired_settings=fingerprint())
if mode=='after':
    previous=json.loads(meta.read_text())
    assert previous['source_sha256']==record['source_sha256'] and previous['paired_settings']==fingerprint()
    record['before']=previous['before']
    assert sha(out/'before.png')==record['before']['sha256']
def render(label):
    assert record['paired_settings']==fingerprint()
    f=out/(label+'.png')
    start=time.monotonic()
    sc.render.filepath=str(f)
    bpy.ops.render.render(write_still=True)
    sun=next(o for o in sc.objects if o.type=='LIGHT' and o.data.type=='SUN')
    record[label]=dict(sha256=sha(f),seconds=round(time.monotonic()-start,2),exposure=sc.view_settings.exposure,sun_energy=sun.data.energy,sun_rotation=list(sun.rotation_euler),scene_mesh_count=sum(o.type=='MESH' for o in sc.objects))
    meta.write_text(json.dumps(record,indent=2)+'\n')
if mode!='after':
    render('before')

# The local origin is V8's first step. +X follows the facade, +Y points inside.
theta=math.radians(59)
def pt(x,y,z):
    return (429.1924+x*math.cos(theta)-y*math.sin(theta),
            105.1165+x*math.sin(theta)+y*math.cos(theta),z)

def node(tree,typ,**attrs):
    n=tree.nodes.new("ShaderNode"+typ)
    for k,v in attrs.items():
        setattr(n,k,v)
    return n
def noise(tree,coord,scale,detail=5):
    n=node(tree,'TexNoise')
    n.inputs['Scale'].default_value=scale
    n.inputs['Detail'].default_value=detail
    tree.links.new(coord,n.inputs['Vector'])
    return n.outputs['Fac']
def ramp(tree,value,a,b,lo,hi):
    n=node(tree,'ValToRGB')
    c,d=n.color_ramp.elements
    c.position=a; d.position=b
    c.color=(*lo,1);d.color=(*hi,1)
    tree.links.new(value,n.inputs['Fac'])
    return n.outputs[0]
def mat(name,a,b=None,freq=1,rough=.82,metal=0,bump=0):
    m=bpy.data.materials.new('ENG7 '+name)
    m.use_nodes=True;t=m.node_tree;p=t.nodes.get('Principled BSDF')
    p.inputs['Roughness'].default_value=rough
    p.inputs['Metallic'].default_value=metal
    if b is None:
        p.inputs['Base Color'].default_value=(*a,1)
    else:
        xyz=node(t,'NewGeometry').outputs['Position']
        t.links.new(ramp(t,noise(t,xyz,freq),.32,.68,a,b),p.inputs['Base Color'])
        if bump:
            q=node(t,'Bump');q.inputs['Strength'].default_value=.45
            q.inputs['Distance'].default_value=bump
            t.links.new(noise(t,xyz,57,3),q.inputs['Height'])
            t.links.new(q.outputs[0],p.inputs['Normal'])
    return m
def poly(name,verts,faces,material):
    mesh=bpy.data.meshes.new(name);mesh.from_pydata(verts,[],faces);mesh.update()
    ob=bpy.data.objects.new(name,mesh);sc.collection.objects.link(ob)
    mesh.materials.append(material)
    return ob
def slab(name,x,y,z,w,d,h,m,angle=0,bevel=0):
    v=[pt(x+u*math.cos(angle)-l*math.sin(angle),y+u*math.sin(angle)+l*math.cos(angle),z+k)
       for k in (0,h) for u,l in [(-w/2,-d/2),(w/2,-d/2),(w/2,d/2),(-w/2,d/2)]]
    ob=poly(name,v,[(3,2,1,0),(4,5,6,7)]+[(i,(i+1)%4,4+(i+1)%4,i+4)for i in range(4)],m)
    if bevel:
        mod=ob.modifiers.new('Edge radius','BEVEL');mod.width=bevel;mod.segments=2
def edge(p,q,material,z=.025,h=.175,w=.19,segments=True):
    x,y=p;a,b=q;length=math.hypot(a-x,b-y)
    n=max(1,round(length/.65)) if segments else 1
    for j in range(n):
        t=(j+.5)/n
        slab('Curb' if segments else 'Line',x+(a-x)*t,y+(b-y)*t,z,length/n-.008,w,h,material,math.atan2(b-y,a-x),.012 if segments else 0)
def daylight():
    world=sc.world.node_tree;dest=world.nodes.get('World Output')
    sun=next(o for o in sc.objects if o.type=='LIGHT' and o.data.type=='SUN')
    sun.rotation_euler=Vector((.475,-.645,.70)).to_track_quat('Z','Y').to_euler()
    sun.data.energy=4.05;sun.data.angle=.033
    sun.data.color=(1,.946,.864)
    sc.view_settings.exposure=-.29
    # Gentle neutral sky fill, with a separate gradient for camera and reflection rays.
    bg=world.nodes.get('Background')
    bg.inputs[0].default_value=(.70,.78,.87,1);bg.inputs[1].default_value=.69
    coords=node(world,'TexCoord').outputs['Generated']
    sep=node(world,'SeparateXYZ');world.links.new(coords,sep.inputs[0])
    sky=ramp(world,sep.outputs[2],.02,.74,(.35,.62,1.02),(.042,.18,.49))
    cloud=noise(world,coords,4.8,8)
    clouds=ramp(world,cloud,.55,.708,(0,0,0),(.86,.86,.86))
    rgb=node(world,'MixRGB');rgb.inputs[2].default_value=(1.55,1.67,1.84,1)
    world.links.new(clouds,rgb.inputs[0]);world.links.new(sky,rgb.inputs[1])
    view=node(world,'Background');view.inputs[1].default_value=1.23
    world.links.new(rgb.outputs[0],view.inputs[0])
    lp=node(world,'LightPath');mix=node(world,'MixShader')
    fac=node(world,'Math',operation='MAXIMUM')
    world.links.new(lp.outputs['Is Camera Ray'],fac.inputs[0]);world.links.new(lp.outputs['Is Glossy Ray'],fac.inputs[1])
    for i,n in enumerate((fac,bg,view)):world.links.new(n.outputs[0],mix.inputs[i])
    world.links.new(mix.outputs[0],dest.inputs[0])

def study():
    daylight()
    clay=mat('Ivory plaster',(.60,.56,.485),(.765,.73,.635),.75,bump=.00065)
    glass=mat('Reflective coated facade',(.028,.047,.072),(.096,.137,.175),.52,.115,.62)
    gray=mat('Sill limestone',(.255,.27,.285),(.44,.47,.5),2,bump=.001)
    steel=mat('Brushed rails',(.64,.67,.72),rough=.26,metal=.78)
    slate=mat('Anthracite',(.055,.058,.061),rough=.43,metal=.53)
    pavers=mat('Granite',(.21,.2,.185),(.50,.47,.42),7,bump=.003)
    curb=mat('Granite curb',(.155,.148,.13),(.28,.264,.24),6,bump=.0026)
    turf=mat('Bermuda grass',(.066,.072,.014),(.36,.281,.096),1.04,bump=.018)
    road=mat('Asphalt aggregate',(.051,.052,.055),(.156,.155,.143),8,bump=.004)
    yellow=mat('Yellow paint',(.62,.41,.041),(.91,.65,.077),7,bump=.003)
    assignments={'eee6d5':clay,'465870':glass,'a7a9ae':gray,'c1c3c5':steel,'55565e':slate,'43484e':slate,'779a4e':turf,'c6bdb3':pavers,'9b9fa3':gray}
    for suffix,m in assignments.items():
        obj=sc.objects.get('B1__'+suffix)
        assert obj, suffix
        obj.data.materials[0]=m
    # Foreground landscaping study only, never fed into simulation.
    slab('Street',17,-16.9,.068,40,11,.04,road)
    slab('Forecourt',0,-4.75,.049,23,9.56,.063,pavers)
    slab('Shoulder',24,-1.5,.064,23,20,.048,pavers)
    lawn=[(11.5,-10.55),(19.6,-20.68),(22,-20.68),(27.5,-15.82),(27.5,6.5),(11.5,6.5)]
    poly('Turf', [pt(x,y,.178) for x,y in lawn],[tuple(range(len(lawn)))],turf)
    for a,b in zip(lawn,lawn[1:]+lawn[:1]):edge(a,b,curb)
    edge((19.5,-21.1),(22.15,-21.1),yellow,.113,.003,.115,False)
    edge((22.15,-21.1),(27.65,-16.24),yellow,.113,.003,.115,False)
    rng=random.Random(291)
    blades=[mat('Ochre',(.32,.245,.077)),mat('Olive',(.105,.121,.029)),mat('Fresh',(.20,.225,.045)),mat('Straw',(.48,.394,.16))]
    verts=[];faces=[];col=[]
    for j in range(128000):
        x=rng.uniform(11.61,27.39);y=rng.uniform(-20.56,6.39)
        if y<max(-10.4-(x-11.5)*1.25, -20.55+(x-22)*.8836):continue
        if abs(x-20)<.78 and abs(y+17)<.61: continue
        k=len(verts);h=rng.uniform(.024,.076)
        w=rng.uniform(.004,.010);a=rng.uniform(0,6.28)
        dx=w*math.cos(a);dy=w*math.sin(a)
        verts.extend([pt(x-dx,y-dy,.175),pt(x+dx,y+dy,.175),pt(x+.015+dy,y-dx,.178+h)])
        faces.append((k,k+1,k+2));col.append(rng.choice((0,0,1,1,2,3)))
    gras=poly('Grass blades',verts,faces,blades[0])
    for c in blades[1:]:gras.data.materials.append(c)
    gras.data.polygons.foreach_set('material_index',col)
    slab('Utility surround',20,-17,.178,1.55,1.23,.04,pavers,bevel=.017)
    slab('Inspection cover',20,-17,.218,.85,.61,.015,curb,bevel=.01)
    for i in range(9):slab('Grate',20-.32+.08*i,-17,.233,.027,.48,.004,slate)
    # Architectural joints on the side return. Keep the building transforms fixed.
    for j in range(5):
        slab('Reveal',14.35,9.245,4.59+j*3.9,3.2,.04,.024,curb)
    for j in range(4):
        slab('Service stair',13.65,7.65+j*.33,.115,2.12,.35,.147*(j+1),gray,bevel=.012)
    for x in (12.68,14.61):
        for j in (0,3):slab('Stair rail',x,7.65+j*.33,.245+j*.147,.034,.034,.92,steel)
        v=[pt(x,7.65,1.16),pt(x,8.64,1.60)]
        cv=bpy.data.curves.new('Top rail','CURVE');cv.dimensions='3D';cv.bevel_depth=.025
        line=cv.splines.new('POLY');line.points.add(1)
        for point,co in zip(line.points,v):point.co=(*co,1)
        cv.materials.append(steel);sc.collection.objects.link(bpy.data.objects.new('Top rail',cv))
if mode!='before':
    study()
    render('after')
