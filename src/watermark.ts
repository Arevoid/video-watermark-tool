export function createMark(){
  return {
    type:'text', x:.1, y:.1, text:'我的水印', font:'Microsoft YaHei',
    bold:false,italic:false,underline:false,border:0,ink:"#000000",size:64, color:'#ffffff', scale:1, stretch:1, opacity:.8,
    image:undefined as HTMLImageElement|undefined, filename:'',
    mode:'static', speed:20, direction:'++', ranges:[] as number[][]
  }
}
export type Mark=ReturnType<typeof createMark>&{path?:string}
export const copyMark=(m:Mark)=>({...m,ranges:m.ranges.map(r=>[...r])})

// Rasterize once per style and resolution. Position, time and direction only affect composition.
const cache=new WeakMap<Mark,{key:string,image?:HTMLImageElement,tile:HTMLCanvasElement,scale:number}>()
function raster(m:Mark,w:number,h:number){
  const key=JSON.stringify([w,h,m.type,m.text,m.font,m.size,m.color,m.scale,m.stretch,m.opacity,m.bold,m.italic,m.underline,m.border,m.ink])
  const old=cache.get(m)
  if(old?.key===key && old.image===m.image)return old.tile
  const tile=document.createElement('canvas')
  const ctx=tile.getContext('2d')!
  const font=(m.italic?'italic ':'')+(m.bold?'bold ':'')+m.size+'px "'+m.font+'", sans-serif'
  ctx.font=font
  const metrics=ctx.measureText(m.text)
  const left=Math.max(0,metrics.actualBoundingBoxLeft)
  const text=m.type==='text'
  const pad=m.border, line=m.underline?m.size*.12:0
  const a=text?2*pad+left+Math.max(metrics.width,metrics.actualBoundingBoxRight):m.image?.naturalWidth
  const b=text?2*pad+line+metrics.actualBoundingBoxAscent+metrics.actualBoundingBoxDescent:m.image?.naturalHeight
  if(!a||!b)return
  const scale=Math.min(m.scale*h/1080,w/a,h/(b*m.stretch))
  tile.width=Math.min(w,Math.ceil(a*scale))
  tile.height=Math.min(h,Math.ceil(b*scale*m.stretch))
  ctx.scale(scale,scale*m.stretch)
  ctx.globalAlpha=m.opacity
  ctx.font=font
  ctx.fillStyle=m.color
  if(text){
    const x=left+pad,y=metrics.actualBoundingBoxAscent+pad
    if(pad){
      ctx.lineJoin='round'
      ctx.lineWidth=2*pad
      ctx.strokeStyle=m.ink
      ctx.strokeText(m.text,x,y)
    }
    ctx.fillText(m.text,x,y)
    if(line)ctx.fillRect(x,b-pad-line/2,metrics.width,line/2)
  }
  else ctx.drawImage(m.image!,0,0)
  cache.set(m,{key,image:m.image,tile,scale:scale*1080/h})
  return tile
}

// [initial pixel, signed pixels/sec, period, offset, reflection limit]
function axis(position:number,length:number,size:number,speed:number,bounce:boolean){
  const limit=length-size
  const start=Math.min(position*length,limit)
  if(!speed || (bounce&&!limit))return [start,0,0,0,0]
  return bounce?[start,speed,2*limit,0,limit]:[start,speed,length+size,size,0]
}
export function coordinate([start,v,period,offset,limit]:number[],time:number){
  if(!period)return Math.floor(start)
  const phase=((start+offset+v*time)%period+period)%period
  return Math.floor(limit?limit-Math.abs(phase-limit):phase-offset)
}
const directions=new WeakMap<object,WeakMap<Mark,string>>()
function bounceDirection(clip:object,m:Mark){
  let map=directions.get(clip)
  if(!map)directions.set(clip,map=new WeakMap())
  let dir=map.get(m)
  if(!dir){
    dir=['++','+-','-+','--'][Math.floor(Math.random()*4)]
    map.set(m,dir)
  }
  return dir
}
export function layers(marks:Mark[],w:number,h:number,clip:object=marks){
  return marks.map((m,index)=>{
    const tile=raster(m,w,h)
    if(!tile)return
    const bounce=m.mode==='bounce'
    const direction=bounce?bounceDirection(clip,m):m.direction
    const diagonal=bounce||m.mode==='diagonal'
    const speed=m.speed*h/1080/(diagonal?Math.SQRT2:1)
    const vx=diagonal||m.mode==='horizontal'?speed*(direction[0]==='+'?1:-1):0
    const vy=diagonal||m.mode==='vertical'?speed*(direction[1]==='+'?1:-1):0
    return {index,tile,scale:cache.get(m)!.scale,x:axis(m.x,w,tile.width,vx,bounce),y:axis(m.y,h,tile.height,vy,bounce),ranges:m.ranges}
  })
}
export function exportLayers(marks:Mark[],w:number,h:number){
  return layers(marks,w,h,{}).map((layer,i)=>{
    if(!layer)throw Error('请补充水印 '+(i+1)+' 的内容')
    const {tile,x,y,ranges}=layer
    if(ranges.some(([a,b])=>!Number.isFinite(a+b)||a<0||b<=a))throw Error('水印 '+(i+1)+' 时间段无效')
    const png=tile.toDataURL().split(',')[1]
    if(!png)throw Error('无法生成水印')
    return {png,x,y,ranges}
  })
}
