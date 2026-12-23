import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
globalThis.document={createElement:()=>({})}
async function load(name){
  const result=await build({entryPoints:['src/'+name+'.ts'],bundle:true,format:'esm',write:false})
  return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))
}
const {timeline,edges}=await load('trim')
const {parseTrack,retime}=await load('effects')
assert.deepEqual(timeline(edges(6,1,2)).keep,[[1,4]])
const cut=timeline([{a:0,b:2},{a:2,b:4,deleted:true},{a:4,b:6}])
assert.deepEqual(cut.timed([{ranges:[[1,5]]},{ranges:[[2,4]]},{ranges:[]}]),[{ranges:[[1,2],[2,3]]},{ranges:[]}])
const track=parseTrack('demo.srt',`1
00:00:01,000 --> 00:00:03,000
cross

2
00:00:02,000 --> 00:00:04,000
drop

3
00:00:05,000 --> 00:00:06,000
later`)
const data=retime(track,false,cut.map)
assert.deepEqual(parseTrack('out.srt',data).cues.map(c=>[c.start,c.end,c.text]),[[1,2,'cross'],[3,4,'later']])
const ass=parseTrack('demo.ass','[Events]\nDialogue: 0,0:00:04.50,0:00:05.50,Default,,0,0,0,,hi,there')
assert.match(retime(ass,true,cut.map),/0:00:02.50,0:00:03.50,Default,,0,0,0,,hi,there/)
const cwd=mkdtempSync(join(tmpdir(),'cut-'))
const ff=(...args)=>execFileSync('ffmpeg',['-v','error',...args],{cwd})
try{
  writeFileSync(join(cwd,'track.srt'),data)
  ff('-f','lavfi','-i','color=black:s=320x180:r=25:d=6','-f','lavfi','-i','sine=d=6','-c:v','libx264','in.mp4')
  ff('-i','in.mp4','-map','0:a:0','-t','0','-c','copy','-f','null','-')
  const graph=cut.keep.map(([a,b],i)=>`[0:v:0]trim=start=${a}:end=${b},setpts=PTS-STARTPTS[cut${i}];[0:a:0]atrim=start=${a}:end=${b},asetpts=PTS-STARTPTS[sound${i}]`).join(';')
  ff('-i','in.mp4','-filter_complex',graph+';[cut0][sound0][cut1][sound1]concat=n=2:v=1:a=1[joined][joined_audio];[joined]subtitles=filename=track.srt[subs]','-map','[subs]','-map','[joined_audio]','-c:a','aac','-c:v','libx264','out.mp4')
  const streams=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json','out.mp4'],{cwd})).streams
  assert.equal(streams.length,2)
  for(const s of streams)assert.ok(Math.abs(+s.duration-4)<.05)
  for(const t of [.5,1.5,2.5,3.5]){
    const frame=ff('-ss',String(t),'-i','out.mp4','-frames:v','1','-pix_fmt','gray','-f','rawvideo','-')
    assert.equal(frame.some(x=>x>100),t===1.5||t===3.5)
  }
  console.log('PASS 6s -> 4s, audio + video, subtitle pixels and timing')
}finally{rmSync(cwd,{recursive:true})}
