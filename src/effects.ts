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
function stamp(t:number){
  const ms=Math.round(t*1000)
  return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60]
    .map(v=>String(v).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0')
}
export function parseTrack(name:string,raw:string){
  const ass=/\.ass$/i.test(name)
  const cues:{start:number,end:number,text:string}[]=[]
  function add(a:string,b:string,line:string){
    const start=seconds(a),end=seconds(b)
    const text=line.replace(/\{[^}]*\}|<[^>]*>/g,'').replace(/\\[nN]/g,'\n').trim()
    if(start>=0&&end>start&&Number.isFinite(end)&&text)cues.push({start,end,text})
  }
  const data=raw.replace(/\r/g,'')
  if(ass){
    for(const row of data.split('\n')){
      if(!/^Dialogue:/i.test(row))continue
      const fields=row.split(',')
      if(fields.length>=10)add(fields[1],fields[2],fields.slice(9).join(','))
    }
  }else for(const block of data.split(/\n[ \t]*\n/)){
    const m=block.match(/(\d+:\d+:\d+[,.]\d+)\s*-->\s*(\d+:\d+:\d+[,.]\d+).*\n([\s\S]+)/)
    if(m)add(m[1],m[2],m[3])
  }
  if(!cues.length)throw Error('未找到有效字幕，请检查 UTF-8 编码和格式')
  const srt=cues.map(({start,end,text},i)=>[i+1,stamp(start)+' --> '+stamp(end),text].join('\n')).join('\n\n')+'\n'
  return {name,ass,raw,cues,srt}
}
const tile=document.createElement('canvas')
export function preview(ctx:CanvasRenderingContext2D,video:HTMLVideoElement,{regions,style:s,track}:Settings){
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
      ctx.imageSmoothingEnabled=!pixel
      if(!pixel){
        ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip()
        ctx.filter='blur('+Math.max(1,10*k)+'px)'
        ctx.fillStyle='#111';ctx.fillRect(x-40*k,y-40*k,w+80*k,h+80*k)
      }
      ctx.drawImage(tile,x,y,w,h)
    }
    ctx.restore()
  }
  if(!track)return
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
