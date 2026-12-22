import {validate,restore,type Preset} from './presets'
import {settings,preview,parseTrack,type Region} from './effects'
import {convertFileSrc,invoke,isTauri} from '@tauri-apps/api/core'
import {listen} from '@tauri-apps/api/event'
import {getCurrentWebview} from '@tauri-apps/api/webview'
import {open,save} from '@tauri-apps/plugin-dialog'
import {join} from '@tauri-apps/api/path'
import {createMark,copyMark,layers,coordinate,exportLayers,type Mark} from './watermark'

const el=(id:string)=>document.getElementById(id)!
const input=(id:string)=>el(id) as HTMLInputElement
const video=document.querySelector('video')!
const canvas=document.querySelector('canvas')!
const progress=document.querySelector('progress')!
const desktop=isTauri()
const defaults={marks:[createMark()],effects:settings()}
const shared=defaults.marks
let effects=defaults.effects
let marks=shared,index=0,mark=marks[0] 
const formats=['mp4','mov','webm','m4v','mkv','avi']
const clips:{name:string,url:string,path?:string,override?:typeof defaults,state?:string}[]=[]
let selected=-1,ready=false,busy=false
const status=(s:unknown)=>el('status').textContent=String(s)
const report=(e:unknown)=>{status(e)}
function update(){
  input('play').disabled=input('seek').disabled=!ready
  input('export').disabled=busy||!ready
  input('batch').disabled=busy||!clips.length
  el('play').textContent=video.paused?'▶':'Ⅱ'
}
function fit(){
  if(!ready)return
  const stage=el('stage')
  const k=Math.min(stage.clientWidth/canvas.width,stage.clientHeight/canvas.height)
  Object.assign(el('frame').style,{width:canvas.width*k+'px',height:canvas.height*k+'px'})
}
new ResizeObserver(fit).observe(el('stage'))
function select(i:number){
  if(busy)return
  selected=i
  marks=clips[i].override?.marks??shared
  effects=clips[i].override?.effects??defaults.effects
  refresh()
  input('local').disabled=false
  input('local').checked=marks!==shared
  edit(0)
  ready=false
  video.pause()
  video.src=clips[i].url
  el('frame').hidden=true
  el('empty').hidden=true
  el('info').textContent=''
  status('正在加载…')
  Array.from(el('list').children).forEach((b,j)=>b.classList.toggle('active',i===j))
  update()
}
function add(items:(File|string)[]){
  if(busy)return
  const first=clips.length
  for(const file of items){
    const name=typeof file==='string'?file.split(/[\\/]/).pop()!:file.name
    if(!formats.includes(name.split('.').pop()!.toLowerCase()))continue
    const i=clips.length
    clips.push(typeof file==='string'?{name,path:file,url:convertFileSrc(file)}:{name,url:URL.createObjectURL(file)})
    const button=document.createElement('button')
    button.textContent=button.title=name
    button.onclick=()=>select(i)
    el('list').append(button)
    button.append(document.createElement('small'))
    state(i)
  }
  el('count').textContent=String(clips.length)
  if(first<clips.length)select(first)
  else status('请选择视频文件')
}
el('empty').onclick=el('add').onclick=async()=>{
  if(!desktop)return input('files').click()
  try{
    const paths=await open({multiple:true,filters:[{name:'视频',extensions:formats}]})
    if(paths)add(paths)
  }catch(e){report(e)}
}
input('files').onchange=()=>add(Array.from(input('files').files!))
if(desktop){
  getCurrentWebview().onDragDropEvent(({payload})=>{
    if(payload.type==='drop')add(payload.paths)
  }).catch(report)
}else{
  window.ondragover=e=>e.preventDefault()
  window.ondrop=e=>{e.preventDefault();add(Array.from(e.dataTransfer!.files))}
}
const time=(s:number)=>[Math.floor(s/60),Math.floor(s%60)].map(n=>String(n).padStart(2,'0')).join(':')
video.onloadedmetadata=()=>{
  canvas.width=video.videoWidth
  canvas.height=video.videoHeight
  if(!canvas.width||!Number.isFinite(video.duration))return status('无法读取视频信息')
  ready=true
  el('frame').hidden=false
  el('info').textContent=canvas.width+' × '+canvas.height
  el('end').textContent=time(video.duration)
  status('')
  fit()
  draw()
  update()
}
video.onerror=()=>{
  ready=false
  update()
  el('empty').hidden=false
  el('frame').hidden=true
  status('视频无法播放，请检查文件或尝试 H.264 MP4')
}
video.onplay=video.onpause=update
el('play').onclick=()=>video.paused?video.play().catch(report):video.pause()
video.ontimeupdate=()=>{
  draw()
  el('now').textContent=time(video.currentTime)
  input('seek').value=String(video.currentTime/video.duration||0)
}
input('seek').oninput=()=>video.currentTime=input('seek').valueAsNumber*video.duration

const ctx=canvas.getContext('2d')!
let hits:{index:number,x:number,y:number,w:number,h:number}[]=[]
function draw(){
  if(!ready)return
  const {width,height}=canvas,t=video.currentTime
  ctx.clearRect(0,0,width,height)
  preview(ctx,video,effects)
  if(draft){
    ctx.strokeStyle='#73e3c3'
    ctx.lineWidth=3
    ctx.strokeRect(draft.x,draft.y,draft.w,draft.h)
  }
  hits=[]
  for(const l of layers(marks,width,height)){
    if(!l||l.ranges.length&&!l.ranges.some(([a,b])=>t>=a&&t<=b))continue
    const x=coordinate(l.x,t),y=coordinate(l.y,t)
    ctx.drawImage(l.tile,x,y)
    hits.unshift({index:l.index,x,y,w:l.tile.width,h:l.tile.height})
  }
}
let frame=0
function animate(){
  draw()
  if(!video.paused)frame=requestAnimationFrame(animate)
}
video.onplaying=()=>{cancelAnimationFrame(frame);animate()}
video.onseeked=draw
function point(e:PointerEvent){
  const r=canvas.getBoundingClientRect()
  return [(e.clientX-r.left)*canvas.width/r.width,(e.clientY-r.top)*canvas.height/r.height]
}
let dx=0,dy=0
canvas.onpointerdown=e=>{
  const [x,y]=point(e)
  if(boxing){
    draft={x,y,w:0,h:0}
    canvas.setPointerCapture(e.pointerId)
    return
  }
  const hit=hits.find(h=>x>=h.x&&x<h.x+h.w&&y>=h.y&&y<h.y+h.h)
  if(!hit)return
  edit(hit.index)
  if(mark.mode!=='static')return
  dx=x-hit.x
  dy=y-hit.y
  canvas.setPointerCapture(e.pointerId)
}
canvas.onpointermove=e=>{
  if(!canvas.hasPointerCapture(e.pointerId))return
  if(draft){
    const [x,y]=point(e)
    draft.w=Math.min(canvas.width,Math.max(0,x))-draft.x
    draft.h=Math.min(canvas.height,Math.max(0,y))-draft.y
    draw()
    return
  }
  const hit=hits.find(h=>h.index===index)
  if(!hit)return
  const [x,y]=point(e)
  mark.x=Math.max(0,Math.min(canvas.width-hit.w,x-dx))/canvas.width
  mark.y=Math.max(0,Math.min(canvas.height-hit.h,y-dy))/canvas.height
  positionFields()
  draw()
}
function positionFields(){
  for(const k of ['x','y'] as const)input(k).value=String(+(mark[k]*100).toFixed(3))
}
function directions(){
  const mode=mark.mode
  el('motion').hidden=mode==='static'
  if(mode==='static')return
  const options=mode==='horizontal'?['向右','向左']:mode==='vertical'?['向下','向上']:['右下','左下','右上','左上']
  const values=mode==='vertical'?['++','+-']:['++','-+','+-','--']
  const select=input('direction')
  select.replaceChildren(...options.map((v,i)=>new Option(v,values[i])))
  select.value=mark.direction
  if(!select.value)select.value=mark.direction='++'
}
function ranges(target=mark.ranges,id='ranges'){
  el(id).replaceChildren()
  target.forEach((pair,i)=>{
    const row=document.createElement('div')
    row.className='pair'
    row.classList.toggle('invalid',!(pair[0]>=0&&pair[1]>pair[0]))
    pair.forEach((n,j)=>{
      const field=document.createElement('input')
      field.type='number'
      field.min='0'
      field.step='any'
      field.value=String(n)
      field.oninput=()=>{
        pair[j]=field.valueAsNumber
        row.classList.toggle('invalid',!(pair[0]>=0&&pair[1]>pair[0]))
        draw()
      }
      row.append(field)
    })
    const del=document.createElement('button')
    del.textContent='×'
    del.onclick=()=>{target.splice(i,1);ranges(target,id);draw()}
    row.append(del)
    el(id).append(row)
  })
}
function edit(i:number){
  index=Math.max(0,Math.min(i,marks.length-1))
  mark=marks[index]
  input('marks').replaceChildren(...marks.map((m,j)=>new Option('水印 '+(j+1)+' · '+(m.type==='text'?m.text:m.filename||'图片'),String(j))))
  input('marks').value=String(index)
  el('editor').hidden=input('copy').disabled=input('remove').disabled=!mark
  draw()
  update()
  if(!mark)return
  for(const t of ['image','text']){
    el(t+'Box').hidden=t!==mark.type
    el(t+'Tab').classList.toggle('active',t===mark.type)
  }
  el('pick').textContent=mark.filename||'选择水印图片'
  input('content').value=mark.text
  for(const k of ['font','color','size','mode','speed'] as const)input(k).value=String(mark[k])
  input('zoom').value=String(Math.round(mark.scale*100))
  input('alpha').value=String(Math.round((1-mark.opacity)*100))
  for(const k of ['zoom','alpha'])el(k+'Value').textContent=input(k).value+'%'
  positionFields()
  directions()
  ranges()
}
function state(i:number,s?:string){
  const clip=clips[i]
  if(s!==undefined)clip.state=s
  const node=el('list').children[i].querySelector('small')!
  node.textContent=node.title=(clip.override?'独立 · ':'')+(clip.state||'待导出')
}
input('local').onchange=()=>{
  const c=clips[selected]
  if(input('local').checked)c.override??={marks:shared.map(copyMark),effects:structuredClone(defaults.effects)}
  else delete c.override
  marks=c.override?.marks??shared
  effects=c.override?.effects??defaults.effects
  refresh()
  state(selected)
  edit(index)
}
input('marks').onchange=()=>edit(Number(input('marks').value))
for(const id of ['new','copy'])el(id).onclick=()=>{
  const next=id==='new'?createMark():copyMark(mark)
  if(id==='new')next.y=(next.y+.1*marks.length)%.85
  marks.push(next)
  edit(marks.length-1)
}
el('remove').onclick=()=>{marks.splice(index,1);edit(index)}
el('range').onclick=()=>{
  const start=+(video.currentTime||0).toFixed(2)
  mark.ranges.push([start,start+3])
  ranges()
  draw()
}
for(const type of ['image','text'])el(type+'Tab').onclick=()=>{mark.type=type;edit(index)}
el('editor').oninput=e=>{
  const field=e.target as HTMLInputElement
  const id=field.id
  if(!id||id==='picture')return
  if(id==='mode'){mark.mode=field.value;directions()}
  if(id==='direction')mark.direction=field.value
  if(id==='content'){
    mark.text=field.value
    input('marks').children[index].textContent='水印 '+(index+1)+' · '+mark.text
  }
  if(id==='font'||id==='color')mark[id]=field.value
  if(id==='zoom'||id==='alpha'){
    el(id+'Value').textContent=field.value+'%'
    if(id==='zoom')mark.scale=+field.value/100
    else mark.opacity=1-+field.value/100
  }
  if(id==='x'||id==='y'||id==='speed'||id==='size'){
    const n=Math.max(+field.min,Math.min(+field.max,+field.value))
    mark[id]=(id==='x'||id==='y')?n/100:n
    field.onchange=()=>field.value=String(n)
  }
  draw()
}
el('pick').onclick=()=>input('picture').click()
input('picture').onchange=async()=>{
  const file=input('picture').files?.[0],target=mark
  if(!file)return
  input('picture').value=''
  const img=new Image()
  const reader=new FileReader()
  try{
    img.src=await new Promise<string>((resolve,reject)=>{
      reader.onload=()=>resolve(String(reader.result))
      reader.onerror=()=>reject(reader.error)
      reader.readAsDataURL(file)
    })
    await img.decode()
    target.image=img
    target.filename=file.name
    if(target===mark)edit(index)
  }catch{status('无法读取水印图片')}

}

async function metadata(url:string){
  const probe=document.createElement('video')
  probe.preload='metadata'
  try{
    await new Promise<void>((resolve,reject)=>{
      const fail=()=>reject(Error('无法读取视频信息'))
      const timer=setTimeout(fail,30000)
      probe.onloadedmetadata=()=>{clearTimeout(timer);resolve()}
      probe.onerror=()=>{clearTimeout(timer);fail()}
      probe.src=url
    })
    const {videoWidth:w,videoHeight:h,duration}=probe
    if(!w||!h||!Number.isFinite(duration)||duration<=0)throw Error('视频信息无效')
    return {w,h,duration}
  }finally{probe.removeAttribute('src');probe.load()}
}
async function run(batch:boolean){
  if(!desktop)return status('请在 Tauri 桌面版中导出')
  if(busy)return
  busy=true
  video.pause()
  const panels=document.querySelectorAll<HTMLElement>('aside,main,footer')
  panels.forEach(p=>p.inert=true)
  update()
  const jobs=batch?clips.map((_,i)=>i):[selected]
  const name=(i:number)=>clips[i].name.replace(/\.[^.]+$/,'_水印.mp4')
  let done=0,failed=0
  try{
    const dest=batch?await open({directory:true,multiple:false}):await save({defaultPath:name(selected),filters:[{name:'MP4',extensions:['mp4']}]})
    if(!dest)return
    jobs.forEach(i=>state(i,'排队中'))
    progress.hidden=false
    progress.value=0
    for(const i of jobs){
      const clip=clips[i]
      let off:(()=>void)|undefined
      try{
        state(i,'准备中')
        status('正在导出 '+(done+1)+' / '+jobs.length)
        const output=batch?await join(dest,(i+1)+'_'+name(i)):dest
        const {w,h,duration}=await metadata(clip.url)
        const job=clip.override??defaults
        const overlays=exportLayers(job.marks,w,h)
        const {regions,style,track,keep}=job.effects
        const ass=track?.ass&&keep
        const subtitle=track?{ass,data:ass?track.raw:track.srt,style}:null
        const masks=regions.map(r=>{
          if(r.ranges.some(([a,b])=>!Number.isFinite(a+b)||a<0||b<=a))throw Error('遮盖时间段无效')
          const x=Math.floor(r.x*w),y=Math.floor(r.y*h)
          return {...r,x,y,w:Math.max(1,Math.min(w,Math.ceil((r.x+r.w)*w))-x),h:Math.max(1,Math.min(h,Math.ceil((r.y+r.h)*h))-y)}
        })
        const quality=input('quality').value
        const rate=quality==='custom'?input('rate').valueAsNumber:8000
        if(!Number.isInteger(rate)||rate<1||rate>500000)throw Error('码率范围为 1–500000 kbps')
        off=await listen<[string,number]>('export-progress',({payload:[codec,seconds]})=>{
          const pct=Math.min(99,Math.floor(seconds/duration*100))
          progress.value=(done*100+pct)/jobs.length
          state(i,codec+' · '+pct+'%')
        })
        await invoke('export_video',{input:clip.path,output,overlays,batch,masks,subtitle,quality,rate})
        state(i,'完成 100%')
      }catch(e){failed++;state(i,'失败 · '+String(e));if(!batch)report(e)}
      finally{off?.();progress.value=++done*100/jobs.length}
    }
    if(batch)status('成功 '+(done-failed)+'，失败 '+failed+' · '+dest)
    else if(!failed)status('导出完成 100%　'+dest)
  }catch(e){report(e)}
  finally{
    progress.hidden=true
    busy=false
    panels.forEach(p=>p.inert=false)
    update()
  }
}
el('export').onclick=()=>run(false)
el('batch').onclick=()=>run(true)

let boxing=false,draft:{x:number,y:number,w:number,h:number}|undefined
let region:Region|undefined
function boxMode(on:boolean){
  boxing=on
  draft=undefined
  canvas.style.cursor=on?'crosshair':'move'
  el('box').textContent=on?'拖动框选 · 点击取消':'＋ 在画面上框选'
  draw()
}
el('box').onclick=()=>boxMode(!boxing)
canvas.onpointercancel=()=>boxMode(false)
canvas.onpointerup=()=>{
  if(!draft)return
  const {x,y,w,h}=draft
  if(Math.abs(w)>=2&&Math.abs(h)>=2){
    effects.regions.push({x:Math.min(x,x+w)/canvas.width,y:Math.min(y,y+h)/canvas.height,
      w:Math.abs(w)/canvas.width,h:Math.abs(h)/canvas.height,effect:'blur',fill:'#000000',ranges:[]})
    showRegion(effects.regions.length-1)
  }
  boxMode(false)
}
function showRegion(i=0){
  region=effects.regions[i]
  input('regions').replaceChildren(...effects.regions.map((_,j)=>new Option('区域 '+(j+1),String(j))))
  input('regions').value=String(i)
  el('regions').hidden=el('region').hidden=!region
  if(!region)return
  input('effect').value=region.effect
  input('fill').value=region.fill
  input('fill').hidden=region.effect!=='solid'
  ranges(region.ranges,'times')
}
input('regions').onchange=()=>showRegion(+input('regions').value)
for(const key of ['effect','fill'] as const)input(key).oninput=()=>{
  region![key]=input(key).value
  input('fill').hidden=region!.effect!=='solid'
  draw()
}
el('erase').onclick=()=>{effects.regions.splice(+input('regions').value,1);showRegion();draw()}
el('interval').onclick=()=>{
  const t=+video.currentTime.toFixed(2)
  region!.ranges.push([t,t+3])
  ranges(region!.ranges,'times')
  draw()
}
input('family').innerHTML=input('font').innerHTML
function syncStyle(){
  for(const [key,value] of Object.entries(effects.style))input(key).value=String(value)
  el('subpick').textContent=effects.track?.name||'导入 SRT / ASS'
  el('clearSub').hidden=!effects.track
  el('original').hidden=!effects.track?.ass
  input('keep').checked=effects.keep
  ;(el('style') as HTMLFieldSetElement).disabled=!!effects.track?.ass&&effects.keep
  draw()
}
function refresh(){boxMode(false);showRegion();syncStyle()}
el('style').oninput=e=>{
  const f=e.target as HTMLInputElement
  Object.assign(effects.style,{[f.id]:f.type==='number'?Math.min(+f.max,Math.max(+f.min,+f.value)):f.value})
  draw()
}
el('style').onchange=syncStyle
input('keep').onchange=()=>{effects.keep=input('keep').checked;syncStyle()}
el('clearSub').onclick=()=>{effects.track=undefined;syncStyle()}
el('subpick').onclick=()=>input('subfile').click()
input('subfile').onchange=async()=>{
  const file=input('subfile').files?.[0],target=effects
  if(!file)return
  input('subfile').value=''
  try{target.track=parseTrack(file.name,await file.text());syncStyle()}catch(e){report(e)}
}
input('quality').onchange=()=>el('rateBox').hidden=input('quality').value!=='custom'
video.onloadeddata=draw
refresh()
edit(0)

const storageKey='yingyin.presets.v1'
let presets:Preset[]=[]
function listPresets(name?:string){
  const items=presets.filter(p=>p.kind===input('kind').value)
  input('presets').replaceChildren(...items.map(p=>new Option(p.name,p.name)))
  if(name)input('presets').value=name
  input('loadPreset').disabled=input('deletePreset').disabled=!items.length
}
function merge(items:Preset[],base=presets){
  if(!Array.isArray(items))throw Error('请选择映印预设 JSON')
  const next=base.slice()
  for(const p of items){
    validate(p)
    const i=next.findIndex(q=>q.kind===p.kind&&q.name===p.name)
    if(i<0)next.push(p)
    else next[i]=p
  }
  try{localStorage.setItem(storageKey,JSON.stringify(next))}
  catch{throw Error('无法保存，请检查本地存储空间或缩小图片')}
  presets=next
  listPresets()
}
try{
  const data=localStorage.getItem(storageKey)
  if(data)merge(JSON.parse(data))
}catch(e){report(e)}
listPresets()
input('kind').onchange=()=>listPresets()
const chosen=()=>presets.find(p=>p.kind===input('kind').value&&p.name===input('presets').value)!
el('savePreset').onclick=()=>{
  const name=input('title').value.trim()
  if(!name)return status('请输入预设名称')
  try{
    merge([input('kind').value==='style'?{name,kind:'style',style:{...effects.style}}:
      {name,kind:'marks',regions:structuredClone(effects.regions),
        marks:marks.map(m=>({...copyMark(m),image:m.image?.src}))}])
    listPresets(name)
    status('已保存 '+name)
  }catch(e){report(e)}
}
el('loadPreset').onclick=async()=>{
  const p=chosen(),target=effects
  try{
    if(p.kind==='style'){
      effects.style={...p.style}
      effects.keep=false
    }else{
      const loaded=await restore(p)
      if(effects!==target||busy)return
      marks.splice(0,marks.length,...loaded)
      effects.regions=structuredClone(p.regions)
    }
    refresh()
    edit(0)
    status('已载入 '+p.name)
  }catch(e){report(e)}
}
el('deletePreset').onclick=()=>{
  try{merge([],presets.filter(p=>p!==chosen()));status('已删除预设')}catch(e){report(e)}
}
el('importPreset').onclick=()=>input('json').click()
input('json').onchange=async()=>{
  const file=input('json').files?.[0]
  if(!file)return
  input('json').value=''
  try{merge(JSON.parse(await file.text()));status('已合并预设，同名已覆盖')}catch(e){report(e)}
}
el('exportPreset').onclick=async()=>{
  const data=JSON.stringify(presets,null,2),defaultPath='映印预设.json'
  try{
    if(desktop){
      const path=await save({defaultPath,filters:[{name:'JSON',extensions:['json']}]})
      if(path)await invoke('save_presets',{path,data})
    }else{
      const link=document.createElement('a')
      link.href=URL.createObjectURL(new Blob([data],{type:'application/json'}))
      link.download=defaultPath
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),1000)
    }
  }catch(e){report(e)}
}
