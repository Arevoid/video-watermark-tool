import {createMark,type Mark} from './watermark'
import {settings,type Region,type Settings} from './effects'

export type Preset={name:string,kind:'style',style:Settings['style']}|
  {name:string,kind:'marks',marks:(Omit<Mark,'image'>&{image?:string})[],regions:Region[]}

function check(valid:unknown):asserts valid{
  if(!valid)throw Error('预设格式或参数无效')
}
const within=(v:number,min=0,max=1)=>Number.isFinite(v)&&v>=min&&v<=max
const color=(v:string)=>typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v)
const times=(v:number[][])=>Array.isArray(v)&&v.every(pair=>Array.isArray(pair)&&pair.length===2&&
  Number.isFinite(pair[0]+pair[1])&&pair[0]>=0&&pair[1]>pair[0])
export function validate(p:Preset){
  check(typeof p.name==='string'&&p.name.trim())
  if(p.kind==='style'){
    const s=p.style
    check(['Microsoft YaHei','SimSun','SimHei','Arial','Georgia'].includes(s.family)&&
      within(s.fontsize,1,500)&&within(s.margin,0,900)&&within(s.outline,0,50)&&
      color(s.primary)&&color(s.stroke)&&['2','5','8'].includes(s.align))
    check(Object.keys(s).every(k=>Object.hasOwn(settings().style,k)))
  }else{
    check(p.kind==='marks'&&Array.isArray(p.marks)&&Array.isArray(p.regions))
    for(const m of p.marks){
      for(const key of ['bold','italic','underline','border','ink','stretch'] as const)
        if(!(key in m))Object.assign(m,{[key]:createMark()[key]})
      check(within(m.border,0,50)&&color(m.ink))
      check(Object.entries(createMark()).every(([k,v])=>k==='image'||typeof m[k as keyof Mark]===typeof v))
      check(['text','image'].includes(m.type)&&color(m.color)&&within(m.x)&&within(m.y)&&
        within(m.stretch,.01,100)&&within(m.scale,.05,3)&&within(m.opacity)&&within(m.speed,1,10000)&&within(m.size,1,999)&&
        ['static','bounce','horizontal','vertical','diagonal'].includes(m.mode)&&
        /^[+-]{2}$/.test(m.direction)&&times(m.ranges))
      check(m.image===undefined||typeof m.image==='string'&&/^data:image\/(png|jpeg|webp);base64,/i.test(m.image))
    }
    for(const r of p.regions)check(['pixel','solid','blur'].includes(r.effect)&&color(r.fill)&&
      within(r.x)&&within(r.y)&&within(r.w)&&within(r.h)&&r.w*r.h>0&&
      r.x+r.w<=1.000001&&r.y+r.h<=1.000001&&times(r.ranges))
  }
}
export async function restore(p:Extract<Preset,{kind:'marks'}>){
  return Promise.all(structuredClone(p.marks).map(async ({image,...m})=>{
    if(!image)return {...m,image:undefined}
    const img=new Image()
    img.src=image
    await img.decode()
    return {...m,image:img}
  }))
}
