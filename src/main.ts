import {edges,valid,timeline,type Segment} from './trim'
import {retime,stamp} from './effects'
import {validate,restore,type Preset} from './presets'
import {settings,preview,parseTrack,type Region} from './effects'
import {convertFileSrc,invoke,isTauri} from '@tauri-apps/api/core'
import {listen} from '@tauri-apps/api/event'
import {getCurrentWebview} from '@tauri-apps/api/webview'
import {getCurrentWindow,UserAttentionType} from '@tauri-apps/api/window'
import {open,save,confirm as askConfirm} from '@tauri-apps/plugin-dialog'
import {join} from '@tauri-apps/api/path'
import {createMark,copyMark,layers,coordinate,exportLayers,type Mark} from './watermark'

const el=(id:string)=>document.getElementById(id)!
const input=(id:string)=>el(id) as HTMLInputElement
const video=document.querySelector('video')!
const canvas=document.querySelector('canvas')!
const progress=document.querySelector('progress')!
const desktop=isTauri()
function emptyProject(){return {marks:[] as Mark[],effects:settings()}}
const defaults=emptyProject()
const shared:Mark[]=defaults.marks
let effects=defaults.effects
let marks=shared,index=0,mark=marks[0] 
const formats=['mp4','mov','webm','m4v','mkv','avi','flv','ts']
const clips:{cuts?:Segment[],history?:Segment[][],choice?:number,name:string,url:string,path?:string,bytes?:number,key:string,track?:ReturnType<typeof parseTrack>|null,lookup?:Promise<void>,project:typeof defaults,state?:string}[]=[]
let selected=-1,ready=false,busy=false
const status=(s:unknown)=>el('status').textContent=String(s)
const report=(e:unknown)=>{status(e)}
function update(){
  input('play').disabled=!ready
  input('export').disabled=busy||!ready
  input('clearList').disabled=input('batch').disabled=busy||!clips.length
  el('play').textContent=video.paused?'▶':'Ⅱ'
}
function fit(){
  if(!ready)return
  const stage=el('stage')
  const k=Math.min(stage.clientWidth/canvas.width,stage.clientHeight/canvas.height)
  Object.assign(el('frame').style,{width:canvas.width*k+'px',height:canvas.height*k+'px'})
}
new ResizeObserver(fit).observe(el('stage'))
type Clip=typeof clips[number]
function matchSubtitle(clip:Clip){
  if(!clip.path||clip.track!==undefined||clip.lookup)return
  clip.lookup=invoke<[string,string]|null>('find_subtitle',{path:clip.path}).then(result=>{
    if(!result||clip.track!==undefined||!clips.includes(clip))return
    clip.track=parseTrack(...result)
    if(clip===clips[selected])syncStyle()
  }).catch(()=>{}).finally(()=>{clip.lookup=undefined})
}
function select(i:number){
  if(busy)return
  if(selected>=0)persist()
  ready=false
  estimate()
  selected=i
  renderCuts()
  matchSubtitle(clips[i])
  marks=clips[i].project.marks
  effects=clips[i].project.effects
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
    const key=typeof file==='string'?localKey+file:
      projectKey+'.browser.'+JSON.stringify([name,file.size,file.lastModified])
    const project=defaults
    clips.push(typeof file==='string'?{name,key,project,path:file,url:convertFileSrc(file)}:
      {name,key,project,bytes:file.size,url:URL.createObjectURL(file)})
    matchSubtitle(clips[i])
    const button=document.createElement('button')
    button.textContent=button.title=name
    const current=()=>Array.from(el('list').children).indexOf(button)
    button.onclick=()=>select(current())
    const remove=document.createElement('span')
    remove.className='deleteClip'
    remove.title='从列表移除'
    remove.textContent='×'
    remove.onclick=button.oncontextmenu=e=>{
      e.preventDefault()
      e.stopPropagation()
      const j=current()
      if(busy||j<0)return
      if(j===selected)persist()
      const [clip]=clips.splice(j,1)
      button.remove()
      if(!clip.path)URL.revokeObjectURL(clip.url)
      el('count').textContent=String(clips.length)
      if(j<selected)selected--
      else if(j===selected){
        if(clips.length)return select(Math.min(j,clips.length-1))
        resetSelection()
      }
      update()
    }
    button.append(remove)
    el('list').append(button)
    button.append(document.createElement('small'))
    state(i)
  }
  el('count').textContent=String(clips.length)
  if(first<clips.length)select(first)
  else status('请选择视频文件')
}
function resetSelection(){
  selected=-1
  ready=false
  renderCuts()
  video.pause()
  video.removeAttribute('src')
  video.load()
  marks=shared
  effects=defaults.effects
  input('local').checked=false
  input('local').disabled=true
  el('frame').hidden=true
  el('empty').hidden=false
  el('info').textContent=''
  estimate()
  el('now').textContent=el('end').textContent='00:00'
  status('')
  refresh()
  edit(0)
}
el('clearList').onclick=async()=>{
  const message='确定清空视频列表？不会删除原文件。'
  if(busy||!(desktop?await askConfirm(message):window.confirm(message))||busy)return
  persist()
  for(const clip of clips)if(!clip.path)URL.revokeObjectURL(clip.url)
  clips.length=0
  el('list').replaceChildren()
  el('count').textContent='0'
  input('files').value=''
  resetSelection()
  update()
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
    el('drop').hidden=busy||payload.type==='leave'||payload.type==='drop'
    if(payload.type==='drop'&&!busy){
      status('正在扫描…')
      invoke<string[]>('scan_videos',{paths:payload.paths}).then(add).catch(report)
    }
  }).catch(report)
}else{
  window.ondragover=e=>{e.preventDefault();el('drop').hidden=false}
  window.ondragleave=e=>{if(!e.relatedTarget)el('drop').hidden=true}
  window.ondrop=e=>{e.preventDefault();el('drop').hidden=true;add(Array.from(e.dataTransfer!.files))}
}
const time=(s:number)=>[Math.floor(s/60),Math.floor(s%60)].map(n=>String(n).padStart(2,'0')).join(':')
function estimate(){
  const bytes=clips[selected]?.bytes
  const source=ready&&bytes?(bytes/1e6).toFixed(2)+' MB':'—'
  const quality=input('quality').value
  const rate=input('rate').valueAsNumber
  const bands:Record<string,number[]>={high:[8000,16000],balanced:[4000,8000],fast:[2000,4000]}
  const rates=bands[quality]??(input('rate').value&&input('rate').validity.valid?[rate*.9,rate*1.1]:[])
  const parts=clips[selected]?.cuts
  const duration=parts?timeline(parts).length:video.duration
  const sizes=rates.map(r=>Math.max(.01,+(duration*r/8000).toFixed(2)))
  el('estimate').textContent=source+' ➜ '+(ready&&sizes.length?'约 '+sizes.join('–')+' MB':'—')
  el('metadata').textContent=ready?'MP4 · '+canvas.width+'×'+canvas.height+' · '+time(duration):'MP4 · — · —'
}
video.onloadedmetadata=()=>{
  canvas.width=video.videoWidth
  canvas.height=video.videoHeight
  if(!canvas.width||!Number.isFinite(video.duration))return status('无法读取视频信息')
  ready=true
  initCuts(clips[selected],video.duration)
  renderCuts()
  paintBands()
  const clip=clips[selected]
  const size=clip.path?invoke<number>('video_size',{path:clip.path}):Promise.resolve(clip.bytes)
  estimate()
  size.then(bytes=>{
    clip.bytes=bytes
    if(clip===clips[selected])estimate()
  }).catch(()=>{})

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
  moveHead()
  draw()
  el('now').textContent=time(video.currentTime)
}

const ctx=canvas.getContext('2d')!
let hits:{index:number,x:number,y:number,w:number,h:number,scale:number}[]=[]
function draw(){
  if(!ready)return
  const {width,height}=canvas,t=video.currentTime
  ctx.clearRect(0,0,width,height)
  preview(ctx,video,{...effects,track:clips[selected]?.track??undefined})
  if(draft){
    ctx.strokeStyle='#73e3c3'
    ctx.lineWidth=3
    ctx.strokeRect(draft.x,draft.y,draft.w,draft.h)
  }
  hits=[]
  const outputTime=clips[selected]?.cuts?.reduce((sum,s)=>s.deleted?sum:sum+Math.max(0,Math.min(t,s.b)-s.a),0)??t
  for(const l of layers(marks,width,height,clips[selected])){
    if(!l||l.ranges.length&&!l.ranges.some(([a,b])=>t>=a&&t<=b))continue
    const x=coordinate(l.x,outputTime),y=coordinate(l.y,outputTime)
    ctx.drawImage(l.tile,x,y)
    hits.unshift({index:l.index,scale:l.scale,x,y,w:l.tile.width,h:l.tile.height})
  }
  const hit=editBox()
  if(page===1&&region){
    const {x,y,w,h}=maskPixels(region,width,height)
    const label=`X ${x}　Y ${y}　宽 ${w}　高 ${h} px`
    const output=el('regionSize')
    if(output.textContent!==label)output.textContent=label
  }
  if(hit){
    ctx.save()
    ctx.lineWidth=pixel()
    ctx.strokeStyle='#73e3c3'
    ctx.fillStyle='#ffffff'
    ctx.strokeRect(hit.x,hit.y,hit.w,hit.h)
    const r=4*pixel()
    for(const {x,y} of corners(hit)){
      ctx.fillRect(x-r,y-r,2*r,2*r)
      ctx.strokeRect(x-r,y-r,2*r,2*r)
    }
    ctx.restore()
  }
}
type Hit=typeof hits[number]
const pixel=()=>canvas.width/Math.max(1,canvas.getBoundingClientRect().width)
const selection=()=>page===0?hits.find(h=>h.index===index):undefined
function maskPixels(r:Region,w:number,h:number){
  const x=Math.floor(r.x*w),y=Math.floor(r.y*h)
  return {x,y,w:Math.max(1,Math.min(w,Math.ceil((r.x+r.w)*w))-x),
    h:Math.max(1,Math.min(h,Math.ceil((r.y+r.h)*h))-y)}
}
function editBox(){
  if(page!==1||!region)return selection()
  return {x:region.x*canvas.width,y:region.y*canvas.height,
    w:region.w*canvas.width,h:region.h*canvas.height}
}
function corners(h:Pick<Hit,'x'|'y'|'w'|'h'>){
  return [0,1,2,3].map(i=>{
    const sx=i&1?1:-1,sy=i&2?1:-1
    return {sx,sy,x:h.x+(sx>0?h.w:0),y:h.y+(sy>0?h.h:0)}
  })
}
function handle(x:number,y:number){
  const hit=editBox()
  if(!hit)return
  const distance=(c:{x:number,y:number})=>Math.hypot(x-c.x,y-c.y)
  const corner=corners(hit).sort((a,b)=>distance(a)-distance(b))[0]
  const radius=page===1?Math.min(9*pixel(),Math.hypot(hit.w,hit.h)*.35):9*pixel()
  if(distance(corner)<=radius)return corner
}
function regionAt(x:number,y:number){
  const u=x/canvas.width,v=y/canvas.height
  const inside=(r:Region)=>u>=r.x&&u<=r.x+r.w&&v>=r.y&&v<=r.y+r.h
  if(region&&inside(region))return region
  for(let i=effects.regions.length-1;i>=0;i--){
    if(inside(effects.regions[i]))return effects.regions[i]
  }
}
function editRegion(e:PointerEvent,x:number,y:number){
  const corner=handle(x,y)
  const target=corner?region:regionAt(x,y)
  if(!target)return
  video.pause()
  if(target!==region)showRegion(effects.regions.indexOf(target))
  const {width,height}=canvas
  const start={...target}
  function axis(pos:number,size:number,delta:number,side:number,length:number){
    if(!side)return [Math.max(0,Math.min(1-size,pos+delta)),size]
    const min=Math.min(size,2/length)
    if(side>0)return [pos,Math.min(1-pos,Math.max(min,size+delta))]
    const end=pos+size
    const left=Math.max(0,Math.min(end-min,pos+delta))
    return [left,end-left]
  }
  resize=ev=>{
    const [px,py]=point(ev)
    const [left,w]=axis(start.x,start.w,(px-x)/width,corner?.sx??0,width)
    const [top,h]=axis(start.y,start.h,(py-y)/height,corner?.sy??0,height)
    Object.assign(target,{x:left,y:top,w,h})
    draw()
  }
  canvas.setPointerCapture(e.pointerId)
}
let resize:((e:PointerEvent)=>void)|undefined
canvas.onlostpointercapture=()=>resize=undefined
let frame=0
function animate(){
  const parts=clips[selected]?.cuts
  if(ready&&parts&&!video.paused&&!video.seeking){
    const t=video.currentTime
    const next=parts.find(s=>!s.deleted&&s.b>t)
    if(!next){video.pause();video.currentTime=video.duration}
    else if(next.a>t)video.currentTime=next.a
  }
  moveHead()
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
  if(!e.isPrimary||e.button!==0)return
  const [x,y]=point(e)
  if(boxing){
    draft={x,y,w:0,h:0}
    canvas.setPointerCapture(e.pointerId)
    return
  }
  if(page===1)return editRegion(e,x,y)
  const corner=handle(x,y)
  const box=selection()
  if(corner&&box){
    video.pause()
    const {sx,sy}=corner
    const {w,h,scale}=box
    const {stretch}=mark
    const ax=corner.x-sx*w,ay=corner.y-sy*h
    resize=ev=>{
      const [px,py]=point(ev)
      const fx=1+sx*(px-x)/w,fy=1+sy*(py-y)/h
      const factor=(fx*w*w+fy*h*h)/(w*w+h*h)
      const maxX=mark.mode!=='static'?canvas.width/w:(sx>0?canvas.width-ax:ax)/w
      const maxY=mark.mode!=='static'?canvas.height/h:(sy>0?canvas.height-ay:ay)/h
      const limit=ev.shiftKey?maxX:Math.min(maxX,maxY)
      mark.scale=Math.max(.05,Math.min(3,scale*limit,scale*(ev.shiftKey?fx:factor)))
      mark.stretch=ev.shiftKey?Math.max(.01,Math.min(100,stretch*Math.max(1/h,Math.min(maxY,fy))*scale/mark.scale)):stretch
      if(mark.mode==='static'){
        const tile=layers([mark],canvas.width,canvas.height)[0]!.tile
        mark.x=Math.max(0,ax-(sx<0?tile.width:0))/canvas.width
        mark.y=Math.max(0,ay-(sy<0?tile.height:0))/canvas.height
        positionFields()
      }
      input('zoom').value=String(Math.round(mark.scale*100))
      el('zoomValue').textContent=input('zoom').value+'%'
      draw()
    }
    canvas.setPointerCapture(e.pointerId)
    return
  }
  const hit=hits.find(h=>x>=h.x&&x<h.x+h.w&&y>=h.y&&y<h.y+h.h)
  if(!hit)return
  switchPage(0)
  edit(hit.index)
  if(mark.mode!=='static')return
  dx=x-hit.x
  dy=y-hit.y
  canvas.setPointerCapture(e.pointerId)
}
canvas.onpointermove=e=>{
  if(!canvas.hasPointerCapture(e.pointerId)){
    const [x,y]=point(e)
    if(boxing){canvas.style.cursor='crosshair';return}
    const c=handle(x,y)
    canvas.style.cursor=c?(c.sx===c.sy?'nwse-resize':'nesw-resize'):page===1?(regionAt(x,y)?'move':'default'):''
    return
  }
  if(resize)return resize(e)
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
const decorations=['bold','italic','underline'] as const
for(const k of decorations)el(k).onclick=()=>{
  mark[k]=!mark[k]
  el(k).classList.toggle('active',mark[k])
  draw()
}
function positionFields(){
  for(const k of ['x','y'] as const)input(k).value=String(+(mark[k]*100).toFixed(3))
}
Array.from(el('mode').children).forEach((option,i)=>{
  const button=document.createElement('button')
  button.title=option.textContent!
  if(option.getAttribute('value')==='bounce'){
    button.setAttribute('aria-label',button.title)
    button.innerHTML=`<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
      <rect x="2" y="2" width="20" height="20" rx="2"/>
      <path d="M5 11L10 18L16 7" stroke-linejoin="round" stroke-linecap="round"/>
      <rect x="14" y="5" width="5" height="5" fill="currentColor" stroke="none"/>
    </svg>`
  }else button.textContent='◎↔↕⤢'[i]
  button.onclick=()=>{
    mark.mode=(option as HTMLOptionElement).value
    directions()
    draw()
  }
  el('modes').append(button)
})
function directions(){
  input('velocity').value=String(mark.speed)
  Array.from(el('modes').children).forEach((b,i)=>b.classList.toggle('active',(el('mode').children[i] as HTMLOptionElement).value===mark.mode))
  const mode=mark.mode
  input('speed').disabled=input('velocity').disabled=mode==='static'
  input('direction').hidden=mode==='static'||mode==='bounce'
  if(input('direction').hidden)return
  const options=mode==='horizontal'?['向右','向左']:mode==='vertical'?['向下','向上']:['右下','左下','右上','左上']
  const values=mode==='vertical'?['++','+-']:['++','-+','+-','--']
  const select=input('direction')
  select.replaceChildren(...options.map((v,i)=>new Option(v,values[i])))
  select.value=mark.direction
  if(!select.value)select.value=mark.direction='++'
}
let page=0
let lane='ranges',active=0
function paintBands(id=lane,choice=active){
  if(id!==(page===1?'times':'ranges'))return
  lane=id
  const host=el('bands')
  host.replaceChildren()
  host.hidden=page>=2||!ready||!(id==='times'?region:mark)
  const pairs=(id==='times'?region:mark)?.ranges??[]
  active=Math.max(0,Math.min(choice,pairs.length-1))
  const rows=el(id).children
  for(const name of ['times','ranges'])
    Array.from(el(name).children).forEach((row,i)=>row.classList.toggle('chosen',name===id&&i===active))
  const d=video.duration
  if(page>=2||!ready||!d)return
  pairs.forEach((pair,i)=>{
    const [a,b]=pair
    if(!(a>=0&&b>a&&a<d))return
    const bar=document.createElement('div')
    bar.className='band'+(i===active?' chosen':'')
    if((Math.min(b,d)-a)/d*host.clientWidth<24)bar.classList.add('narrow')
    bar.innerHTML='<i></i><i></i>'
    bar.title=(id==='times'?'遮盖':'水印')+' '+(i+1)+' · '+a+' – '+b+' 秒'
    bar.style.left=a/d*100+'%'
    bar.style.width=(Math.min(b,d)-a)/d*100+'%'
    host.append(bar)
    bar.onpointerdown=e=>{
      e.preventDefault()
      if(busy||e.button!==0)return
      const left=e.target===bar.firstChild,right=e.target===bar.lastChild
      const width=host.clientWidth
      host.setPointerCapture(e.pointerId)
      paintBands(id,i)
      let dragged=false
      host.onpointerup=ev=>{
        if(!dragged&&!left&&!right&&ev.pointerId===e.pointerId)
          video.currentTime=d*Math.max(0,Math.min(1,(ev.clientX-host.getBoundingClientRect().left)/width))
      }
      host.onpointermove=ev=>{
        if(!host.hasPointerCapture(e.pointerId)||ev.pointerId!==e.pointerId)return
        if(!dragged&&Math.abs(ev.clientX-e.clientX)<3)return
        dragged=true
        const delta=(ev.clientX-e.clientX)*d/width
        const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,+v.toFixed(3)))
        const end=Math.min(d,b),gap=Math.min(.01,end-a)
        if(left)pair[0]=clamp(a+delta,0,end-gap)
        else if(right)pair[1]=clamp(end+delta,a+gap,d)
        else{
          pair[0]=clamp(a+delta,0,d-(end-a))
          pair[1]=Math.min(d,pair[0]+(end-a))
        }
        rows[i].querySelectorAll('input').forEach((f,j)=>f.value=String(pair[j]))
        paintBands(id,i)
        draw()
      }
      host.onlostpointercapture=()=>{host.onpointermove=host.onpointerup=null}
    }
  })
}
const seekBar=el('timeline')
seekBar.onpointerdown=e=>{
  if(!ready||busy||e.button!==0||bands.contains(e.target as Node))return
  seekBar.setPointerCapture(e.pointerId)
  const rect=seekBar.getBoundingClientRect()
  const seek=(ev:PointerEvent)=>{
    if(ev.pointerId!==e.pointerId||busy||!ready)return
    video.currentTime=video.duration*Math.max(0,Math.min(1,(ev.clientX-rect.left)/rect.width))
    moveHead()
  }
  seek(e)
  seekBar.onpointermove=seek
  seekBar.onlostpointercapture=()=>seekBar.onpointermove=null
}
const bands=el('bands')
bands.title='在空白处拖选时段，拖动两端调整范围'
bands.onpointerdown=e=>{
  const target=(lane==='times'?region:mark)?.ranges
  if(busy||page>=2||!ready||!target||e.target!==bands||e.button!==0)return
  const rect=bands.getBoundingClientRect()
  const seconds=(x:number)=>Math.max(0,Math.min(video.duration,+((x-rect.left)/rect.width*video.duration).toFixed(3)))
  const start=seconds(e.clientX)
  bands.setPointerCapture(e.pointerId)
  let pair:number[]|undefined
  bands.onpointermove=ev=>{
    if(!bands.hasPointerCapture(ev.pointerId)||ev.pointerId!==e.pointerId)return
    const end=seconds(ev.clientX)
    if(end===start||(!pair&&Math.abs(ev.clientX-e.clientX)<3))return
    if(!pair){pair=[];target.push(pair)}
    pair[0]=Math.min(start,end)
    pair[1]=Math.max(start,end)
    ranges(target,lane,target.length-1)
    draw()
  }
  bands.onpointerup=()=>{if(!pair)video.currentTime=start}
  bands.onlostpointercapture=()=>{bands.onpointermove=bands.onpointerup=null}
}
function switchPage(i:number){
  el("bottom").hidden=i===3
  page=i
  boxMode(i===1&&!effects.regions.length)
  ;['addPage','removePage','subPage','trimPage'].forEach((id,j)=>{
    el(id).hidden=i!==j
    el('pages').children[j].classList.toggle('active',i===j)
  })
  input('kind').value=i===2?'style':'marks'
  el('naming').hidden=true
  listPresets()
  paintBands(i===1?'times':'ranges',0)
}
Array.from(el('pages').children).forEach((b,i)=>(b as HTMLElement).onclick=()=>switchPage(i))
function period(partial:boolean){
  el('all').classList.toggle('active',!partial)
  el('partial').classList.toggle('active',partial)
}
el('all').onclick=()=>{mark.ranges=[];ranges();draw()}
el('partial').onclick=()=>period(true)
function addRange(target:number[][],id:string){
  const start=+(video.currentTime||0).toFixed(2)
  const end=ready?Math.min(video.duration,start+3):start+3
  target.push([start<end?start:Math.max(0,end-3),end])
  ranges(target,id,target.length-1)
  draw()
}
function ranges(target=mark.ranges,id='ranges',choice=0){
  if(id==='ranges')period(!!target.length)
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
      field.onfocus=()=>paintBands(id,i)
      field.oninput=()=>{
        pair[j]=field.valueAsNumber
        paintBands(id,i)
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
  paintBands(id,choice)
}
function edit(i:number,keepRows=false){
  index=Math.max(0,Math.min(i,marks.length-1))
  mark=marks[index]
  if(keepRows){
    Array.from(el('layers').children).forEach((row,j)=>row.classList.toggle('active',j===index))
  }else renderLayers()
  el('editor').hidden=!mark
  el('typeStyle').hidden=mark?.type!=='text'
  draw()
  update()
  if(!mark)return paintBands('ranges')
  el('imageBox').hidden=mark.type!=='image'
  el('outlineRow').hidden=mark.type!=='text'
  el('pick').title=mark.path||'选择水印图片'
  el('pick').textContent=mark.filename||'选择水印图片'
  for(const k of ['font','color','size','mode','speed','ink','border'] as const)input(k).value=String(mark[k])
  for(const k of decorations)el(k).classList.toggle('active',mark[k])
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
  node.textContent=node.title=(clip.project!==defaults?'独立 · ':'')+(clip.state||'待导出')
}
input('local').onchange=()=>{
  const c=clips[selected]
  if(!input('local').checked){
    try{localStorage.removeItem(c.key)}catch(e){report(e)}
  }
  c.project=input('local').checked?loadProject(c.key)??{marks:shared.map(copyMark),effects:structuredClone(defaults.effects)}:defaults
  marks=c.project.marks
  effects=c.project.effects
  persist()
  refresh()
  state(selected)
  edit(index)
}
function rowActions(row:HTMLElement){
  return function action(icon:string,title:string,run:()=>void){
      const button=document.createElement('button')
      button.textContent=icon
      button.title=title
      button.onclick=run
      if(row.childElementCount)button.className='icon'
      row.append(button)
    }
}
function renderLayers(){
  el('layers').replaceChildren(...marks.map((m,i)=>{
    const row=document.createElement('div')
    row.className='pair'+(i===index?' active':'')
    const name=m.type==='text'?m.text||'文字':m.filename||'图片'
    const action=rowActions(row)
    if(m.type==='text'){
      const icon=document.createElement('strong')
      icon.textContent='T'
      const content=document.createElement('input')
      content.value=m.text
      content.placeholder='水印内容'
      content.setAttribute('aria-label','水印内容')
      content.onfocus=()=>{if(index!==i)edit(i,true)}
      row.onclick=e=>{if(e.target===row||e.target===icon)content.focus()}
      content.oninput=()=>{m.text=content.value;draw()}
      row.append(icon,content)
    }else action((m.type==='text'?'T  ':'▧  ')+name,name,()=>edit(i))
    action('⧉','复制',()=>{marks.push(copyMark(m));edit(marks.length-1);el('layers').lastElementChild?.scrollIntoView({block:'nearest'})})
    action('🗑︎','删除',()=>{marks.splice(i,1);edit(i<index?index-1:index)})
    return row
  }))
}
function appendMark(next:Mark){
  next.y=(next.y+.1*marks.length)%.85
  marks.push(next)
  edit(marks.length-1)
  el('layers').lastElementChild?.scrollIntoView({block:'nearest'})
}
el('new').onclick=()=>appendMark(createMark())
el('newImage').onclick=()=>pickImage(true)
el('editor').oninput=e=>{
  const field=e.target as HTMLInputElement
  const id=field.id
  if(!id||id==='picture')return
  if(id==='velocity'){
    mark.speed=Math.min(10000,Math.max(1,+field.value))
    input('speed').value=String(mark.speed)
    field.onchange=()=>field.value=String(mark.speed)
  }
  if(id==='direction')mark.direction=field.value
  if(id==='ink'||id==='font'||id==='color')mark[id]=field.value
  if(id==='zoom'||id==='alpha'){
    el(id+'Value').textContent=field.value+'%'
    if(id==='zoom')mark.scale=+field.value/100
    else mark.opacity=1-+field.value/100
  }
  if(id==='border'||id==='x'||id==='y'||id==='speed'||id==='size'){
    const n=Math.max(+field.min,Math.min(+field.max,+field.value))
    mark[id]=(id==='x'||id==='y')?n/100:n
    if(id==='speed')input('velocity').value=String(n)
    field.onchange=()=>field.value=String(n)
  }
  draw()
}
async function readImage(path:string){
  const image=new Image()
  image.src=await invoke<string>('watermark_image',{path})
  await image.decode()
  return image
}
el('pick').onclick=()=>pickImage(false)
async function pickImage(create:boolean){
  const owner=marks
  const target:Mark=create?{...createMark(),type:'image'}:mark
  try{
    let image:HTMLImageElement,filename:string,path:string|undefined
    if(desktop){
      const selected=await open({multiple:false,filters:[{name:'图片',extensions:['png','jpg','jpeg','webp']}]})
      if(!selected)return
      path=selected
      image=await readImage(path)
      filename=path.split(/[\\/]/).pop()!
    }else{
      const picker=input('picture')
      picker.value=''
      const file=await new Promise<File|undefined>(resolve=>{
        picker.onchange=()=>resolve(picker.files?.[0])
        picker.oncancel=()=>resolve(undefined)
        picker.click()
      })
      if(!file)return
      filename=file.name
      const src=await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader()
        reader.onload=()=>resolve(String(reader.result))
        reader.onerror=()=>reject(reader.error)
        reader.readAsDataURL(file)
      })
      image=await decodeEmbedded(src)
    }
    if(owner!==marks||busy)return
    Object.assign(target,{image,path,filename})
    if(create)appendMark(target)
    else edit(index)
    el('warning').hidden=true
    persist()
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
const exportDirKey='yingyin.lastExportDir'
let lastExportDir=''
try{lastExportDir=localStorage.getItem(exportDirKey) || ''}catch{}
el('openExport').onclick=async()=>{
  if(!desktop)return status('请在 Tauri 桌面版中打开导出文件夹')
  if(!lastExportDir)return status('暂无导出记录，请先导出视频')
  try{await invoke('open_export_folder',{path:lastExportDir})}
  catch(e){report('无法打开导出文件夹 · '+String(e))}
}
let audio:AudioContext|undefined
function notifyCompletion(){
  getCurrentWindow().requestUserAttention(UserAttentionType.Informational).catch(console.warn)
  if(!audio)return
  const start=audio.currentTime
  const tone=audio.createOscillator(),volume=audio.createGain()
  tone.frequency.value=880
  volume.gain.setValueAtTime(0,start)
  volume.gain.linearRampToValueAtTime(.12,start+.02)
  volume.gain.exponentialRampToValueAtTime(.001,start+.38)
  tone.connect(volume).connect(audio.destination)
  tone.start(start)
  tone.stop(start+.4)
}
async function run(batch:boolean){
  if(!desktop)return status('请在 Tauri 桌面版中导出')
  if(busy)return
  try{
    audio??=new AudioContext()
    audio.resume().catch(console.warn)
  }catch(e){console.warn(e)}
  busy=true
  video.pause()
  const panels=document.querySelectorAll<HTMLElement>('aside,main,footer')
  panels.forEach(p=>p.inert=true)
  update()
  const jobs=batch?clips.map((_,i)=>i):[selected]
  const names=jobs.map(i=>clips[i].name.replace(/\.[^.]+$/,'')+'.mp4')
  let done=0,failed=0
  try{
    let dest:string,outputs:string[]
    while(true){
      const folder=await open({directory:true,multiple:false,title:'选择导出目录（保留原文件名）'})
      if(!folder)return
      dest=folder
      outputs=await Promise.all(names.map(name=>join(folder,name)))
      const conflict=await invoke<string|null>('export_conflict',{outputs})
      if(!conflict)break
      if(!await askConfirm('目标文件已存在，为防止覆盖，请选择其他导出目录。\\n'+conflict,
        {okLabel:'重新选择',cancelLabel:'取消'}))return
    }
    jobs.forEach(i=>state(i,'排队中'))
    progress.hidden=false
    progress.value=0
    for(const i of jobs){
      const clip=clips[i]
      let off:(()=>void)|undefined
      try{
        state(i,'准备中')
        status('正在导出 '+(done+1)+' / '+jobs.length)
        const output=outputs[done]
        const {w,h,duration}=await metadata(clip.url)
        const cut=timeline(initCuts(clip,duration))
        const cuts=clip.cuts!.some(s=>s.deleted)?cut.keep:[]
        const job=clip.project
        const overlays=exportLayers(job.marks,w,h)
        await clip.lookup
        const {track}=clip
        const {regions,style,keep}=job.effects
        const ass=track?.ass&&keep
        const data=track?(cuts.length?retime(track,!!ass,cut.map):ass?track.raw:track.srt):''
        const subtitle=data?{ass,data,style}:null
        const masks=regions.map(r=>{
          if(r.ranges.some(([a,b])=>!Number.isFinite(a+b)||a<0||b<=a))throw Error('遮盖时间段无效')
          return {...r,...maskPixels(r,w,h)}
        })
        const quality=input('quality').value
        const rate=quality==='custom'?input('rate').valueAsNumber:8000
        if(!Number.isInteger(rate)||rate<1||rate>500000)throw Error('码率范围为 1–500000 千比特每秒')
        off=await listen<[string,number]>('export-progress',({payload:[codec,seconds]})=>{
          const pct=Math.min(99,Math.floor(seconds/cut.length*100))
          progress.value=(done*100+pct)/jobs.length
          state(i,codec+' · '+pct+'%')
        })
        await invoke('export_video',{input:clip.path,output,cuts,overlays:cuts.length?cut.timed(overlays):overlays,masks:cuts.length?cut.timed(masks):masks,subtitle,quality,rate})
        try{
          lastExportDir=dest
          localStorage.setItem(exportDirKey,lastExportDir)
        }catch(e){console.warn('无法记录导出目录',e)}
        state(i,'完成 100%')
      }catch(e){failed++;state(i,'失败 · '+String(e));if(!batch)report(e)}
      finally{off?.();progress.value=++done*100/jobs.length}
    }
    try{notifyCompletion()}catch(e){console.warn(e)}
    if(batch)status('成功 '+(done-failed)+'，失败 '+failed+' · '+dest)
    else if(!failed)status('导出完成 100%　'+outputs[0])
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
  el('box').classList.toggle('active',on)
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
  if(region&&boxing)boxMode(false)
  const items=effects.regions
  el('regions').replaceChildren(...items.map((item,j)=>{
    const row=document.createElement('div')
    row.className='pair'+(i===j?' active':'')
    const action=rowActions(row)
    const name='区域 '+(j+1)
    action(name,name,()=>showRegion(j))
    row.onclick=e=>{if(e.target===row)showRegion(j)}
    action('⧉','复制区域',()=>{
      items.push(structuredClone(item))
      showRegion(items.length-1)
    })
    action('🗑︎','删除区域',()=>{
      items.splice(j,1)
      showRegion(j<i?i-1:Math.min(i,items.length-1))
    })
    return row
  }))
  el('region').hidden=!region
  el('regions').children[i]?.scrollIntoView({block:'nearest'})
  draw()
  if(!region)return paintBands('times')
  input('effect').value=region.effect
  input('fill').value=region.fill
  input('fill').hidden=region.effect!=='solid'
  ranges(region.ranges,'times')
}
for(const key of ['effect','fill'] as const)input(key).oninput=()=>{
  region![key]=input(key).value
  input('fill').hidden=region!.effect!=='solid'
  draw()
}
el('interval').onclick=()=>addRange(region!.ranges,'times')
input('family').innerHTML=input('font').innerHTML
function syncStyle(){
  const track=clips[selected]?.track
  input('subpick').disabled=selected<0
  for(const [key,value] of Object.entries(effects.style))input(key).value=String(value)
  el('subpick').textContent=track?.name||'导入 SRT / ASS'
  el('clearSub').hidden=!track
  el('original').hidden=!track?.ass
  input('keep').checked=effects.keep
  ;(el('style') as HTMLFieldSetElement).disabled=!!track?.ass&&effects.keep
  draw()
}
function refresh(){boxMode(page===1&&!effects.regions.length);showRegion();syncStyle()}
el('style').oninput=e=>{
  const f=e.target as HTMLInputElement
  Object.assign(effects.style,{[f.id]:f.type==='number'?Math.min(+f.max,Math.max(+f.min,+f.value)):f.value})
  draw()
}
el('style').onchange=syncStyle
input('keep').onchange=()=>{effects.keep=input('keep').checked;syncStyle()}
el('clearSub').onclick=()=>{clips[selected].track=null;syncStyle()}
el('subpick').onclick=()=>input('subfile').click()
const stem=(name:string)=>name.replace(/\.[^.]+$/,'').toLowerCase()
input('subfile').onchange=async()=>{
  const files=Array.from(input('subfile').files!)
  const current=clips[selected]
  input('subfile').value=''
  for(const file of files){
    try{
      const track=parseTrack(file.name,await file.text())
      if(busy)return
      const targets=clips.filter(c=>stem(c.name)===stem(file.name))
      if(!targets.length&&files.length===1&&current)targets.push(current)
      for(const clip of targets)clip.track=track
      if(targets.length)status('已匹配 '+targets.map(c=>c.name).join('、'))
      syncStyle()
    }catch(e){report(e)}
  }
}
input('quality').onchange=()=>{
  el('rateBox').hidden=input('quality').value!=='custom'
  estimate()
}
input('rate').oninput=estimate
video.onloadeddata=draw
refresh()
edit(0)

const storageKey='yingyin.presets.v1'
let presets:Preset[]=[]
function listPresets(name?:string){
  const items=presets.filter(p=>p.kind===input('kind').value)
  input('presets').replaceChildren(...items.map(p=>new Option(p.name,p.name)))
  input('presets').prepend(new Option(input('kind').value==='style'?'字幕预设':'水印预设',''))
  input('presets').value=name??''
  input('deletePreset').disabled=!input('presets').value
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
el('saveAs').onclick=()=>{el('naming').hidden=!el('naming').hidden;input('title').focus()}
el('savePreset').onclick=()=>{
  const name=input('title').value.trim()
  if(!name)return status('请输入预设名称')
  try{
    merge([input('kind').value==='style'?{name,kind:'style',style:{...effects.style}}:
      {name,kind:'marks',regions:structuredClone(effects.regions),
        marks:marks.map(m=>({...copyMark(m),path:undefined,image:m.image?.src}))}])
    listPresets(name)
    el('naming').hidden=true
    status('已保存 '+name)
  }catch(e){report(e)}
}
el('presets').onchange=async()=>{
  input('deletePreset').disabled=!input('presets').value
  if(!input('presets').value)return
  const p=chosen(),target=effects
  try{
    if(p.kind==='style'){
      effects.style={...p.style}
      effects.keep=false
    }else{
      const loaded=await restore(p)
      if(effects!==target||busy||chosen()!==p)return
      for(const m of loaded)delete m.path
      marks.splice(0,marks.length,...loaded)
      effects.regions=structuredClone(p.regions)
    }
    refresh()
    edit(0)
    persist()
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

// Current projects are separate from portable presets.
const projectKey='yingyin.project.v1'
const localKey=projectKey+'.video.'
type Project=typeof defaults
type Snapshot={marks:Extract<Preset,{kind:'marks'}>['marks'],effects:Project['effects']}
function snapshot(project:Project):Snapshot{
  const effects=project.effects
  const marks=project.marks.map(m=>({...m,image:m.path?undefined:m.image?.src??pendingImages.get(m)}))
  validate({name:'当前',kind:'marks',marks,regions:effects.regions})
  validate({name:'当前',kind:'style',style:effects.style})
  return {effects,marks}
}
const pendingImages=new WeakMap<Mark,string>()
function hydrate(data:Snapshot):Project{
  const {marks:items,effects}=data
  effects.track=undefined
  validate({name:'当前',kind:'marks',marks:items,regions:effects.regions})
  validate({name:'当前',kind:'style',style:effects.style})
  const marks=items.map(({image,...fields})=>{
    const m:Mark={...fields,image:undefined}
    if(m.path||image){
      if(image)pendingImages.set(m,image)
      const load=m.path?readImage(m.path):decodeEmbedded(image!)
      load.then(img=>{
        pendingImages.delete(m)
        if(!m.image){m.image=img;draw()}
      }).catch(()=>{
        if(m.image)return
        const warning='水印图片无法加载，请重新选择 '+(m.path||m.filename)
        status(warning)
        el('warning').hidden=false
        el('warning').textContent=warning+'  ×'
      })
    }
    return m
  })
  return {marks,effects}
}
async function decodeEmbedded(src:string){
  const img=new Image()
  img.src=src
  await img.decode()
  return img
}
el('warning').onclick=()=>el('warning').hidden=true
function loadProject(key:string):Project|undefined{
  try{
    const raw=localStorage.getItem(key)
    if(raw){
      const data=JSON.parse(raw)
      return data.shared===true?undefined:hydrate(data)
    }
  }catch(e){report(e)}
  return undefined
}
function persist(){
  const omitDialogue=(key:string,value:unknown)=>key==="dialogue"?undefined:value
  try{
    const clip=clips[selected]
    if(clip&&clip.project!==defaults)
      localStorage.setItem(clip.key,JSON.stringify(snapshot(clip.project),omitDialogue))
    localStorage.setItem(projectKey,JSON.stringify({
      ...snapshot(defaults),quality:input('quality').value,rate:input('rate').value
    },omitDialogue))
  }catch(e){status(e instanceof DOMException?'自动保存失败，请检查本地存储空间':'自动保存暂停，请检查时间段或样式参数')}
}
try{
  const raw=localStorage.getItem(projectKey)
  if(raw){
    const data=JSON.parse(raw)
    const project=hydrate(data)
    shared.splice(0,shared.length,...project.marks)
    defaults.effects=effects=project.effects
    input('quality').value=data.quality
    input('rate').value=data.rate
    el('rateBox').hidden=data.quality!=='custom'
    refresh()
    edit(0)
  }
}catch(e){status('当前方案恢复失败 '+e)}
let pendingSave=0
function scheduleSave(){
  clearTimeout(pendingSave)
  pendingSave=window.setTimeout(persist,180)
}
for(const event of ['click','input','change','pointerup','pointercancel']){
  for(const host of [el('props'),canvas,bands,input('quality'),input('rate')])
    host.addEventListener(event,scheduleSave,true)
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)persist()})
window.addEventListener('pagehide',persist)

function initCuts(c:Clip,d:number){
  if(!c.cuts){
    try{
      const saved=JSON.parse(localStorage.getItem(c.key+'.cuts')||'null')
      if(valid(saved,d))c.cuts=saved
    }catch(e){report(e)}
  }
  return c.cuts??=edges(d)
}
function changeCuts(c:Clip,next:Segment[],choice=0,undo=false){
  if(!next.some(s=>!s.deleted))return status('至少保留一个片段')
  if(!undo){
    const history=c.history??=[]
    history.push(c.cuts!)
    if(history.length>50)history.shift()
  }
  c.cuts=next
  c.choice=choice
  try{localStorage.setItem(c.key+'.cuts',JSON.stringify(next))}catch(e){report(e)}
  if(c===clips[selected])renderCuts()
}
function splitAt(i?:number){
  const c=clips[selected],parts=c?.cuts
  if(!parts||!ready)return
  const t=video.currentTime
  const j=parts.findIndex(s=>t>s.a&&t<s.b)
  if(j<0||i!==undefined&&i!==j)return status('请将播放头移到片段内部')
  const next=parts.slice()
  next.splice(j,1,{...parts[j],b:t},{...parts[j],a:t})
  changeCuts(c,next,j+1)
}
function toggleCut(c:Clip,i:number){
  changeCuts(c,c.cuts!.map((s,j)=>i===j?{...s,deleted:!s.deleted}:s),i)
}
el('split').onclick=()=>splitAt()
el('discard').onclick=()=>{
  const c=clips[selected]
  if(c?.cuts)toggleCut(c,c.choice??0)
}
el('undo').onclick=()=>{
  const c=clips[selected],prev=c?.history?.pop()
  if(prev)changeCuts(c,prev,0,true)
}
el('applyCuts').onclick=async()=>{
  if(busy||!clips.length)return
  const h=input('headCut').valueAsNumber,t=input('tailCut').valueAsNumber
  const jobs=clips.slice()
  const planned:Segment[][]=[]
  const panels=document.querySelectorAll<HTMLElement>('aside,main,footer')
  busy=true
  panels.forEach(p=>p.inert=true)
  update()
  try{
    for(const c of jobs){
      status('检查时长 · '+c.name)
      const {duration}=await metadata(c.url)
      initCuts(c,duration)
      planned.push(edges(duration,h,t))
    }
    jobs.forEach((c,i)=>changeCuts(c,planned[i]))
    status('已套用到 '+jobs.length+' 个视频')
  }catch(e){status(jobs[planned.length]?.name+' · '+e)}
  finally{busy=false;panels.forEach(p=>p.inert=false);update()}
}

const thumbnails=new Map<string,string>()
let thumbQueue=Promise.resolve()
function thumbnail(c:Clip,t:number,node:HTMLElement){
  const key=c.key+'@'+t
  const show=(url:string)=>node.style.backgroundImage='url("'+url+'")'
  const cached=thumbnails.get(key)
  if(cached)return show(cached)
  thumbQueue=thumbQueue.then(async()=>{
    if(!node.isConnected)return
    let url=thumbnails.get(key)
    if(!url){
      if(c.path)url=await invoke<string>('thumbnail',{path:c.path,t})
      else{
        const v=document.createElement('video')
        try{
          await new Promise<void>((resolve,reject)=>{
            const timer=setTimeout(reject,10000)
            v.onseeked=()=>{clearTimeout(timer);resolve()}
            v.onerror=()=>{clearTimeout(timer);reject()}
            v.onloadedmetadata=()=>v.currentTime=t
            v.src=c.url
          })
          const img=document.createElement('canvas')
          img.width=144;img.height=80
          img.getContext('2d')!.drawImage(v,0,0,144,80)
          url=img.toDataURL('image/jpeg')
        }finally{v.removeAttribute('src');v.load()}
      }
      if(thumbnails.size>=160)thumbnails.delete(thumbnails.keys().next().value!)
      thumbnails.set(key,url)
    }
    show(url)
  }).catch(e=>console.warn('缩略图读取失败',e))
}
const track=el('strip')
let scrubPointer:number|undefined
function scrub(e:PointerEvent){
  const c=clips[selected],parts=c?.cuts
  if(!ready||busy||!parts)return
  const rect=track.getBoundingClientRect()
  const t=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))*video.duration
  video.currentTime=t
  const index=parts.findIndex(s=>t<s.b)
  const choice=index<0?parts.length-1:index
  if(c.choice!==choice||e.type==='pointerdown'){
    c.choice=choice
    renderCuts()
    if(page===3)el('segments').children[choice].scrollIntoView({block:'nearest'})
  }
  moveHead()
}
track.onpointerdown=e=>{
  if(!ready||busy||e.button!==0||scrubPointer!==undefined||
    (e.target as Element).closest('.headSplit'))return
  track.setPointerCapture(e.pointerId)
  scrubPointer=e.pointerId
  video.pause()
  scrub(e)
}
track.onpointermove=e=>{
  if(e.pointerId===scrubPointer)scrub(e)
}
track.onpointerup=e=>{
  if(e.pointerId===scrubPointer){
    scrub(e)
    scrubPointer=undefined
  }
}
track.onpointercancel=track.onlostpointercapture=e=>{
  if(e.pointerId===scrubPointer)scrubPointer=undefined
}
document.addEventListener('keydown',e=>{
  if(e.key!=='Delete'||page!==3||busy||!ready||e.repeat||e.isComposing||
    e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey)return
  const target=e.target
  if(target instanceof HTMLElement&&(target.isContentEditable||
    target.closest('input,textarea,select,[role="textbox"]')))return
  const c=clips[selected],i=c?.choice??0
  if(c?.cuts?.[i]&&!c.cuts[i].deleted){
    e.preventDefault()
    toggleCut(c,i)
  }
})
function moveHead(){
  const head=el('strip').querySelector('i')
  seekBar.style.setProperty('--played',(ready?video.currentTime/video.duration*100:0)+'%')
  if(head&&ready)head.style.left=video.currentTime/video.duration*100+'%'
}
function renderCuts(){
  const strip=el('strip'),list=el('segments'),c=clips[selected]
  strip.replaceChildren()
  moveHead()
  list.replaceChildren()
  el('kept').textContent=''
  input('undo').disabled=!c?.history?.length
  input('split').disabled=input('discard').disabled=!ready
  if(!ready||!c?.cuts)return
  estimate()
  const parts=c.cuts,d=video.duration,choice=c.choice??0
  el('kept').textContent='保留 '+stamp(timeline(parts).length).replace(',','.')
  el('discard').textContent=parts[choice].deleted?'恢复选中':'删除选中'
  const ticks=Math.max(1,Math.min(8,Math.floor(strip.clientWidth/76)))
  for(let i=0;i<=ticks;i++){
    const tick=document.createElement('span')
    tick.textContent=time(d*i/ticks)
    tick.style.left=100*i/ticks+'%'
    tick.style.transform='translateX('+(-100*i/ticks)+'%)'
    strip.append(tick)
  }
  parts.forEach((s,i)=>{
    const row=document.createElement('div')
    row.className='pair'+(s.deleted?' deleted':'')
    const label=[s.a,s.b].map(t=>stamp(t).replace(/^00:/,'').replace(',','.')).join(' – ')
    const selectPart=(t:number)=>{
      video.pause()
      video.currentTime=t
      c.choice=i
      if(page!==3)switchPage(3)
      renderCuts()
      list.children[i].scrollIntoView({block:'nearest'})
    }
    const tile=document.createElement('button')
    tile.title=label
    tile.style.width=(s.b-s.a)/d*100+'%'
    tile.classList.toggle('deleted',!!s.deleted)
    tile.classList.toggle('active',choice===i)
    tile.onclick=e=>{if(e.detail===0)selectPart(s.a)}
    strip.append(tile)
    thumbnail(c,(s.a+s.b)/2,tile)
    function action(text:string,title:string,run:()=>void){
      const b=document.createElement('button')
      b.textContent=text;b.title=title;b.onclick=run
      row.append(b)
      return b
    }
    action(label,label,()=>selectPart(s.a)).classList.toggle('active',choice===i)
    action('✂','在播放头分割此段',()=>splitAt(i))
    action(s.deleted?'恢复':'✕',s.deleted?'恢复':'删除',()=>toggleCut(c,i))
    list.append(row)
  })
  const head=document.createElement('i')
  const scissors=document.createElement('button')
  scissors.className='headSplit'
  scissors.title='在播放头处分割'
  scissors.setAttribute('aria-label',scissors.title)
  scissors.textContent='✂'
  scissors.onclick=()=>splitAt()
  head.append(scissors)
  strip.append(head)
  moveHead()
}
renderCuts()
