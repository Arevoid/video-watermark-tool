import {parseAss,drawAss,type Dialogue} from './ass'
export const settings=()=>({
  regions:[] as Region[],
  style:{family:'Microsoft YaHei',fontsize:54,primary:'#ffffff',stroke:'#000000',outline:3,align:'2',margin:60},
  track:undefined as ReturnType<typeof parseTrack>|undefined,keep:true
})
export type Settings=ReturnType<typeof settings>
export type Region={x:number,y:number,w:number,h:number,effect:string,fill:string,ranges:number[][]}

function seconds(value:string){
  return value.trim().replace(',','.').split(':').reduce((sum,n)=>sum*60+Number(n),0)
}
export function stamp(t:number){
  const ms=Math.round(t*1000)
  return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60]
    .map(v=>String(v).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0')
}
export function parseTrack(name:string,raw:string){
  const ass=/\.ass$/i.test(name)
  const cues:{start:number,end:number,text:string,dialogue?:Dialogue}[]=[]
  function add(a:string,b:string,line:string,dialogue?:Dialogue){
    const start=seconds(a),end=seconds(b)
    const text=line.replace(/\{[^}]*\}|<[^>]*>/g,'').replace(/\\[nN]/g,'\n').trim()
    if(start>=0&&end>start&&Number.isFinite(end)&&text)cues.push({start,end,text,dialogue})
  }
  const data=raw.replace(/\r/g,'')
  if(ass){
    const dialogue=parseAss(data)
    for(const row of data.split('\n')){
      if(!/^Dialogue:/i.test(row))continue
      const fields=row.split(',')
      if(fields.length>=10){
        const line=fields.slice(9).join(',')
        add(fields[1],fields[2],line,dialogue(fields,line))
      }
    }
  }else for(const block of data.split(/\n[ \t]*\n/)){
    const m=block.match(/(\d+:\d+:\d+[,.]\d+)\s*-->\s*(\d+:\d+:\d+[,.]\d+).*\n([\s\S]+)/)
    if(m)add(m[1],m[2],m[3])
  }
  if(!cues.length)throw Error('未找到有效字幕，请检查 UTF-8 编码和格式')
  const srt=cues.map(({start,end,text},i)=>[i+1,stamp(start)+' --> '+stamp(end),text].join('\n')).join('\n\n')+'\n'
  return {name,ass,raw,cues,srt}
}
const patch=document.createElement('canvas')
const tile=document.createElement('canvas')
export function preview(ctx:CanvasRenderingContext2D,video:HTMLVideoElement,{regions,style:s,track,keep}:Settings){
  const {width:W,height:H}=ctx.canvas,t=video.currentTime,k=H/1080
  let painted=false
  if(video.readyState>=2)for(const r of regions){
    if(r.ranges.length&&!r.ranges.some(([a,b])=>a<=t&&t<=b))continue
    if(!painted){
      ctx.drawImage(video,0,0,W,H)
      painted=true
    }
    const x=r.x*W,y=r.y*H,w=r.w*W,h=r.h*H
    ctx.save()
    ctx.fillStyle=r.fill
    if(r.effect==='solid')ctx.fillRect(x,y,w,h)
    else{
      const pixel=r.effect==='pixel',scale=pixel?Math.max(2,20*k):1
      tile.width=Math.max(1,Math.round(w/scale))
      tile.height=Math.max(1,Math.round(h/scale))
      tile.getContext('2d')!.drawImage(ctx.canvas,x,y,w,h,0,0,tile.width,tile.height)
      patch.width=Math.max(1,Math.round(w))
      patch.height=Math.max(1,Math.round(h))
      const p=patch.getContext('2d')!
      p.imageSmoothingEnabled=!pixel
      // Keep an opaque copy under the blur where the filter samples outside the tile.
      p.drawImage(tile,0,0,patch.width,patch.height)
      if(!pixel){
        p.filter='blur('+Math.max(1,10*k)+'px)'
        p.drawImage(tile,0,0,patch.width,patch.height)
        p.filter='none'
      }
      const edge=Math.max(1,Math.min(16,Math.floor(Math.min(w,h)/6)))
      p.globalCompositeOperation='destination-in'
      for(const horizontal of [true,false]){
        const length=horizontal?patch.width:patch.height
        const g=p.createLinearGradient(0,0,horizontal?length:0,horizontal?0:length)
        const stop=Math.min(.5,edge/length)
        g.addColorStop(0,'transparent')
        g.addColorStop(stop,'black')
        g.addColorStop(1-stop,'black')
        g.addColorStop(1,'transparent')
        p.fillStyle=g
        p.fillRect(0,0,patch.width,patch.height)
      }
      ctx.drawImage(patch,x,y,w,h)
    }
    ctx.restore()
  }
  if(!track)return
  if(track.ass&&keep){
    for(const cue of track.cues){
      if(cue.start<=t&&t<cue.end&&cue.dialogue)drawAss(ctx,cue.dialogue)
    }
    return
  }
  const lines=track.cues.filter(c=>c.start<=t&&t<c.end).flatMap(c=>c.text.split('\n'))
  ctx.save()
  const size=s.fontsize*k,line=size*1.2
  ctx.font=size+'px "'+s.family+'"'
  ctx.textBaseline='middle';ctx.textAlign='center'
  ctx.fillStyle=s.primary;ctx.strokeStyle=s.stroke;ctx.lineWidth=2*s.outline*k;ctx.lineJoin='round'
  const top=s.align==='2'?H-s.margin*k-lines.length*line:s.align==='8'?s.margin*k:(H-lines.length*line)/2
  lines.forEach((text,i)=>{
    const y=top+(i+.5)*line
    if(s.outline)ctx.strokeText(text,W/2,y,W)
    ctx.fillText(text,W/2,y,W)
  })
  ctx.restore()
}

export function retime(track:ReturnType<typeof parseTrack>,ass:boolean,map:(a:number,b:number)=>number[][]){
  let count=0
  if(!ass)return track.cues.flatMap(c=>map(c.start,c.end).map(([a,b])=>
    [++count,stamp(a)+' --> '+stamp(b),c.text].join('\n'))).join('\n\n')
  const clock=(t:number)=>stamp(Math.round(t*100)/100).replace(',','.').slice(0,-1).replace(/^0/,'')
  const data=track.raw.split(/\r?\n/).flatMap(line=>{
    if(!/^Dialogue:/i.test(line))return [line]
    const [prefix,a,b,...rest]=line.split(',')
    if(!a||!b)return []
    return map(seconds(a),seconds(b)).map(([x,y])=>{
      count++
      return [prefix,clock(x),clock(y),...rest].join(',')
    })
  }).join('\n')
  return count?data:''
}
