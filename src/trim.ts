export type Segment={a:number,b:number,deleted?:boolean}
export function edges(d:number,h=0,t=0):Segment[]{
  if(!Number.isFinite(d+h+t)||h<0||t<0||h+t>=d)throw Error('裁剪后须保留有效时长')
  return [{a:0,b:h,deleted:true},{a:h,b:d-t},{a:d-t,b:d,deleted:true}].filter(s=>s.b>s.a)
}
export function valid(parts:Segment[],duration:number){
  return Array.isArray(parts)&&parts.every((s,i)=>s&&s.a===(i?parts[i-1].b:0)&&s.b>s.a&&Number.isFinite(s.b))
    &&parts.some(s=>!s.deleted)&&Math.abs(parts.at(-1)!.b-duration)<.001
}
export function timeline(parts:Segment[]){
  let length=0
  const keep: number[][]=[]
  for(const {a,b,deleted} of parts)if(!deleted){
    length+=b-a
    if(keep.at(-1)?.[1]===a)keep.at(-1)![1]=b
    else keep.push([a,b])
  }
  function map(a:number,b:number){
    let offset=0
    const result:number[][]=[]
    for(const [start,end] of keep){
      const x=Math.max(start,a),y=Math.min(end,b)
      if(y>x)result.push([offset+(x-start),offset+(y-start)])
      offset+=end-start
    }
    return result
  }
  function timed<T extends {ranges:number[][]}>(items:T[]){
    return items.flatMap(item=>{
      if(!item.ranges.length)return [item]
      const ranges=item.ranges.flatMap(([a,b])=>map(a,b))
      return ranges.length?[{...item,ranges}]:[]
    })
  }
  return {keep,length,map,timed}
}
