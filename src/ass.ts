const defaults={
  family:'Arial',size:18,primary:'#ffffffff',stroke:'#000000ff',
  bold:false,italic:false,outline:2,align:2,left:10,right:10,vertical:10
}
type Style=typeof defaults
type Run={text:string,style:Style}
export type Dialogue={
  width:number,height:number,base:Style,lines:Run[][],pos?:number[]
}

function colour(value:string,fallback:string,inline=false){
  const hex=value?.match(/^&H([\da-f]{1,8})&?$/i)?.[1]
  if(!hex&&!/^-?\d+$/.test(value))return fallback
  const n=hex?parseInt(hex,16):Number(value)>>>0
  const byte=(v:number)=>(v&255).toString(16).padStart(2,'0')
  const alpha=inline?fallback.slice(-2):byte(255-(n>>>24))
  return '#'+byte(n)+byte(n>>>8)+byte(n>>>16)+alpha
}

function number(value:string,fallback:number,min=0){
  const n=Number(value)
  return value&&Number.isFinite(n)&&n>=min?n:fallback
}

function overrides(d:Dialogue,s:Style,block:string){
  for(const tag of block.replace(/\\t\([^)]*\)/gi,'').split('\\').slice(1).map(v=>v.trim())){
    const [,key='',arg='']=tag.match(/^(bord|an|pos|fs|fn|[13]?c|b|i)(.*)$/i)??[]
    switch(key.toLowerCase()){
      case 'fn': if(arg.trim())s.family=arg.trim(); break
      case 'fs': s.size=number(arg,s.size,0.01); break
      case 'bord': s.outline=number(arg,s.outline); break
      case 'c': case '1c': s.primary=colour(arg,s.primary,true); break
      case '3c': s.stroke=colour(arg,s.stroke,true); break
      case 'b': if(/^-?\d+$/.test(arg))s.bold=!!Number(arg); break
      case 'i': if(/^-?\d+$/.test(arg))s.italic=!!Number(arg); break
      case 'an': if(/^[1-9]$/.test(arg))d.base.align=Number(arg); break
      case 'pos': {
        const coords=arg.match(/^\(([^,]+),([^,]+)\)$/)?.slice(1)
        if(coords?.every(v=>v.trim()&&Number.isFinite(+v)))d.pos=coords.map(Number)
      }
    }
  }
}

const standard='Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding'
const columns=(v:string)=>v.toLowerCase().split(',').map(k=>k.trim())

export function parseAss(data:string){
  const styles=new Map<string,Style>()
  let section='',format=columns(standard),width=0,height=0
  for(const row of data.split('\n')){
    const line=row.trim()
    if(line.startsWith('[')){section=line.toLowerCase();continue}
    const split=line.indexOf(':')
    if(split<0)continue
    const key=line.slice(0,split).trim().toLowerCase(),value=line.slice(split+1).trim()
    if(key==='playresx')width=number(value,width,1)
    if(key==='playresy')height=number(value,height,1)
    if(section!=='[v4+ styles]')continue
    if(key==='format')format=columns(value)
    if(key!=='style')continue
    const values=value.split(',')
    const f=Object.fromEntries(format.map((k,i)=>[k,values[i]?.trim()??'']))
    if(!f.name)continue
    styles.set(f.name.toLowerCase(),{
      family:f.fontname||defaults.family,size:number(f.fontsize,18,0.01),
      primary:colour(f.primarycolour,defaults.primary),stroke:colour(f.outlinecolour,defaults.stroke),
      bold:!!Number(f.bold),italic:!!Number(f.italic),outline:number(f.outline,2),
      align:/^[1-9]$/.test(f.alignment)?+f.alignment:2,
      left:number(f.marginl,10),right:number(f.marginr,10),vertical:number(f.marginv,10)
    })
  }
  width ||= height===1024?1280:height*4/3||384
  height ||= width===1280?1024:width*3/4
  return (fields:string[],text:string)=>{
    const base={...(styles.get(fields[3].trim().toLowerCase())??styles.get('default')??defaults)}
    base.left=number(fields[5],base.left,1)
    base.right=number(fields[6],base.right,1)
    base.vertical=number(fields[7],base.vertical,1)
    const d:Dialogue={width,height,base,lines:[[]]}
    const current={...base}
    for(const part of text.split(/(\{[^}]*\}|\\[Nn])/)){
      if(!part)continue
      if(part.startsWith('{')&&part.endsWith('}'))overrides(d,current,part.slice(1,-1))
      else if(/^\\[Nn]$/.test(part))d.lines.push([])
      else d.lines.at(-1)!.push({text:part.replace(/\\h/g,'\u00a0'),style:{...current}})
    }
    return d
  }
}

export function drawAss(ctx:CanvasRenderingContext2D,d:Dialogue){
  const {width:w,height:h}=ctx.canvas
  const sx=w/d.width,sy=h/d.height,s=d.base
  const glyphScale=sy*0.75 // Match libass glyph height without scaling positions.
  const col=(s.align-1)%3,row=Math.floor((s.align-1)/3)
  const left=s.left*sx,right=w-s.right*sx
  const x=d.pos?d.pos[0]*sx:[left,(left+right)/2,right][col]
  const anchor=d.pos?d.pos[1]*sy:[h-s.vertical*sy,h/2,s.vertical*sy][row]
  ctx.save()
  ctx.textAlign='left'
  ctx.textBaseline='middle'
  ctx.lineJoin='round'
  const lines=d.lines.map(line=>{
    let width=0,height=0
    const runs=line.map(({text,style})=>{
      const size=style.size*glyphScale
      const font=(style.italic?'italic ':'')+(style.bold?'bold ':'')+size+'px '+JSON.stringify(style.family)
      ctx.font=font
      const offset=width
      width+=ctx.measureText(text).width
      height=Math.max(height,size)
      return {text,style,font,offset}
    })
    return {runs,width,height:height||s.size*glyphScale}
  })
  let y=anchor-lines.reduce((sum,l)=>sum+l.height,0)*(2-row)/2
  for(const line of lines){
    for(const {text,style,font,offset} of line.runs){
      const px=x-line.width*col/2+offset,py=y+line.height/2
      ctx.font=font
      if(style.outline){
        ctx.lineWidth=2*style.outline*glyphScale
        ctx.strokeStyle=style.stroke
        ctx.strokeText(text,px,py)
      }
      ctx.fillStyle=style.primary
      ctx.fillText(text,px,py)
    }
    y+=line.height
  }
  ctx.restore()
}
