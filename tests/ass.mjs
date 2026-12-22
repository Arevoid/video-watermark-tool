// Run with node tests/ass.mjs
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const result=await build({entryPoints:['src/effects.ts'],bundle:true,format:'esm',write:false})
globalThis.document={createElement:()=>({})}
const {parseTrack,preview,settings}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))
const state=settings()
state.track=parseTrack('sample.ass',String.raw `[Script Info]
PlayResX: 960
PlayResY: 540
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, Bold, Italic, Outline, Alignment, MarginL, MarginR, MarginV
Style: Default,Arial,30,&H000000FF,&H00FF0000,-1,0,2,7,20,40,12
Style: Other,Mono,20,&H80FF0000,&H00000000,0,-1,0,3,10,30,15
[Events]
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,A
Dialogue: 0,0:00:01.00,0:00:02.00,Other,,0,0,0,,B
Dialogue: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,{\an5\pos(100,80)\c&H00FF00&}C{\fs40\fnTest\b0\i1\bord3\1c&H112233&\3c&HFFFFFF&\unknown}D`)
function draw(currentTime){
  const calls=[]
  preview({
    canvas:{width:1920,height:1080},save(){},restore(){},measureText:()=>({width:20}),
    strokeText(){},fillText(text,x,y){calls.push([text,x,y,this.font,this.fillStyle,this.strokeStyle,this.lineWidth])}
  },{currentTime},state)
  return calls
}
assert.deepEqual(draw(0)[0],['A',40,46.5,'bold 45px "Arial"','#ff0000ff','#0000ffff',6])
assert.deepEqual(draw(1)[0].slice(0,5),['B',1840,1035,'italic 30px "Mono"','#0000ff7f'])
assert.equal(draw(2)[0][4],'#00ff00ff')
assert.deepEqual(draw(2)[1],['D',200,160,'italic 60px "Test"','#332211ff','#ffffffff',9])
state.keep=false
const panel=draw(0)
assert.equal(panel[0][3],'54px "Microsoft YaHei"')
state.keep=true
state.track=parseTrack('sample.srt','1\n00:00:00,000 --> 00:00:01,000\nA')
assert.deepEqual(draw(0),panel)
