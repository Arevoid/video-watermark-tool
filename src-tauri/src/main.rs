#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs, path::PathBuf};
use tauri::Emitter;
use tauri_plugin_shell::{process::CommandEvent, ShellExt};

#[derive(serde::Deserialize)]
struct Overlay {
    png: String,
    x: [f64; 5],
    y: [f64; 5],
    ranges: Vec<[f64; 2]>,
}

// Mirrors coordinate() in watermark.ts. Keep filter syntax on the Rust side.
fn coordinate([start, speed, period, offset, limit]: [f64; 5]) -> String {
    if period == 0.0 {
        return start.floor().to_string();
    }
    let phase = format!("mod(mod({start}+{offset}+({speed})*t,{period})+{period},{period})");
    if limit > 0.0 {
        format!("floor({limit}-abs({phase}-{limit}))")
    } else {
        format!("floor({phase}-{offset})")
    }
}

#[derive(serde::Deserialize)]
struct Mask {
    x: u32, y: u32, w: u32, h: u32,
    effect: String, fill: String, ranges: Vec<[f64; 2]>,
}

#[derive(serde::Deserialize)]
struct Style {
    family: String, fontsize: f64, primary: String, stroke: String,
    outline: f64, align: String, margin: f64,
}

#[derive(serde::Deserialize)]
struct Subtitle {
    ass: bool, data: String, style: Style,
}

fn rgb(color: &str) -> Result<&str, String> {
    color.strip_prefix('#').filter(|v| v.len()==6 && v.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| "无效颜色".to_string())
}

fn ass_color(color: &str) -> Result<String, String> {
    let c = rgb(color)?;
    Ok(format!("&H00{}{}{}", &c[4..], &c[2..4], &c[..2]))
}

fn enable(ranges: &[[f64; 2]]) -> String {
    if ranges.is_empty() { return String::new(); }
    let expr = ranges.iter().map(|[a,b]| format!("between(t,{a},{b})"))
        .collect::<Vec<_>>().join("+");
    format!(":enable='{expr}'")
}

#[tauri::command]
fn video_size(path: String) -> Result<u64, String> {
    std::fs::metadata(path).map(|m| m.len()).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_presets(path: PathBuf, data: String) -> Result<(), String> {
    if !path.is_absolute() || !path.extension().is_some_and(|v| v.eq_ignore_ascii_case("json")) {
        return Err("请选择 JSON 文件".into());
    }
    fs::write(path, data).map_err(|e| e.to_string())
}

#[tauri::command]
fn export_conflict(outputs: Vec<PathBuf>) -> Result<Option<PathBuf>, String> {
    for path in outputs {
        if path.try_exists().map_err(|e| e.to_string())? {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

#[tauri::command]
async fn export_video(app: tauri::AppHandle, input: PathBuf, output: PathBuf, overlays: Vec<Overlay>,
    cuts: Vec<[f64; 2]>, masks: Vec<Mask>, subtitle: Option<Subtitle>, quality: String, rate: u32)
    -> Result<(), String>
{
    if !input.is_absolute() || !input.is_file() || !output.is_absolute()
        || !output.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
    {
        return Err("请选择有效的视频和 MP4 输出路径".into());
    }
    if output.try_exists().map_err(|e| e.to_string())? {
        return Err("目标文件已存在，请选择其他导出目录".into());
    }
    // Encode beside the destination so a failed attempt leaves existing files intact.
    let dir = tempfile::tempdir_in(output.parent().ok_or("输出目录无效")?)
        .map_err(|e| e.to_string())?;
    let result = tempfile::Builder::new().suffix(".mp4").tempfile_in(dir.path())
        .map_err(|e| e.to_string())?.into_temp_path();
    let mut images = Vec::new();
    let mut filters = Vec::new();
    let mut source = String::from("0:v:0");
    let mut audio_map = "0:a?";
    let mut audio_codec = "copy";
    if !cuts.is_empty() {
        // Probe stream presence without encoding. Silent inputs need a video-only concat.
        let probe = app.shell().sidecar("ffmpeg").map_err(|e| e.to_string())?
            .args(["-nostdin", "-v", "error", "-i"]).arg(&input)
            .args(["-map","0:a:0","-t","0","-c","copy","-f","null","-"])
            .output().await.map_err(|e| e.to_string())?;
        let audio = probe.status.success();
        if !audio && !String::from_utf8_lossy(&probe.stderr).contains("matches no streams") {
            return Err(String::from_utf8_lossy(&probe.stderr).into_owned());
        }
        let mut inputs = String::new();
        let mut previous = 0.0;
        for (i, &[a,b]) in cuts.iter().enumerate() {
            if a < previous || b <= a || !b.is_finite() || !a.is_finite() {
                return Err("无效的裁剪片段".into());
            }
            previous = b;
            filters.push(format!("[0:v:0]trim=start={a}:end={b},setpts=PTS-STARTPTS[cut{i}]"));
            inputs.push_str(&format!("[cut{i}]"));
            if audio {
                filters.push(format!("[0:a:0]atrim=start={a}:end={b},asetpts=PTS-STARTPTS[sound{i}]"));
                inputs.push_str(&format!("[sound{i}]"));
            }
        }
        let outputs = if audio {
            audio_map = "[joined_audio]";
            audio_codec = "aac";
            "1[joined][joined_audio]"
        } else { "0[joined]" };
        filters.push(format!("{inputs}concat=n={}:v=1:a={outputs}", cuts.len()));
        source = "joined".into();
    }
    for (i, mask) in masks.into_iter().enumerate() {
        let Mask {x,y,w,h,effect,fill,ranges} = mask;
        let when = enable(&ranges);
        let next = format!("mask{i}");
        if effect == "solid" {
            let color = rgb(&fill)?;
            filters.push(format!("[{source}]drawbox=x={x}:y={y}:w={w}:h={h}:color=0x{color}:t=fill{when}[{next}]"));
        } else {
            let radius = (w.min(h)/2).min(16);
            let op = match effect.as_str() {
                "blur" => format!("boxblur={radius}:3"),
                "pixel" => "pixelize=20:20".to_string(),
                _ => return Err("无效遮盖方式".into()),
            };
            let edge = (w.min(h) / 6).clamp(1, 16);
            filters.push(format!("[{source}]format=yuv444p,split[base{i}][part{i}];[part{i}]crop={w}:{h}:{x}:{y},split[fx{i}][matte{i}];[matte{i}]trim=end_frame=1,format=gray,geq=lum='255*min(1,(0.5+min(min(X,W-1-X),min(Y,H-1-Y)))/{edge})'[alpha{i}];[fx{i}]{op}[filtered{i}];[filtered{i}][alpha{i}]alphamerge[patch{i}];[base{i}][patch{i}]overlay={x}:{y}:format=yuv444{when}[{next}]"));
        }
        source = next;
    }
    if let Some(sub) = subtitle {
        let file = if sub.ass { "track.ass" } else { "track.srt" };
        fs::write(dir.path().join(file), sub.data).map_err(|e| e.to_string())?;
        let mut filter = format!("[{source}]subtitles=filename={file}");
        if !sub.ass {
            let s = sub.style;
            if !s.family.chars().all(|c| c.is_alphanumeric() || c==' ')
                || !matches!(s.align.as_str(), "2"|"5"|"8") {
                return Err("字幕字体或位置无效".into());
            }
            // FFmpeg converts SRT to ASS with PlayResY=288.
            let unit = 288.0 / 1080.0;
            // Compensate for libass glyph height relative to Canvas.
            let glyph_unit = unit * 4.0 / 3.0;
            filter.push_str(&format!(":force_style='FontName={},FontSize={},PrimaryColour={},OutlineColour={},Outline={},Shadow=0,Alignment={},MarginV={}'",
                s.family, s.fontsize*glyph_unit, ass_color(&s.primary)?, ass_color(&s.stroke)?,
                s.outline*glyph_unit, s.align, (s.margin*unit - 3.0).round().max(0.0)));
        }
        filters.push(format!("{filter}[subs]"));
        source = "subs".into();
    }
    for (i, layer) in overlays.into_iter().enumerate() {
        let n = i + 1;
        let image = dir.path().join(format!("{n}.png"));
        fs::write(&image, STANDARD.decode(layer.png).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        images.push(image);
        let mut filter = format!("[{source}][{n}:v:0]overlay=x='{}':y='{}':eval=frame:repeatlast=1:format=yuv444",
            coordinate(layer.x), coordinate(layer.y));
        filter.push_str(&enable(&layer.ranges));
        source = format!("v{n}");
        filters.push(format!("{filter}[{source}]"));
    }
    if filters.is_empty() {
        filters.push("[0:v:0]null[out]".into());
        source = "out".into();
    }
    let (qp, preset, nv, amf) = match quality.as_str() {
        "high" => ("17", "medium", "p6", "quality"),
        "fast" => ("27", "ultrafast", "p1", "speed"),
        "balanced" | "custom" => ("22", "veryfast", "p4", "balanced"),
        _ => return Err("画质选项无效".into()),
    };
    let graph = filters.join(";");
    let mapping = format!("[{source}]");

    let mut error = String::new();
    for codec in ["h264_nvenc", "h264_qsv", "h264_amf", "libx264"] {
        let _ = app.emit("export-progress", (codec, 0.0));
        let mut cmd = app.shell().sidecar("ffmpeg")
            .map_err(|e| format!("无法加载 FFmpeg：{e}"))?
            .current_dir(dir.path().to_path_buf())
            .args(["-hide_banner", "-nostdin", "-y", "-loglevel", "error",
                   "-nostats", "-progress", "pipe:1", "-i"])
            .arg(&input);
        for image in &images {
            cmd = cmd.arg("-i").arg(image);
        }
        cmd = cmd.args(["-filter_complex", graph.as_str(),
                   "-map", mapping.as_str(), "-map", audio_map, "-c:a", audio_codec,
                   "-pix_fmt", "yuv420p", "-c:v", codec]);
        cmd = match codec {
            "h264_nvenc" => cmd.args(["-preset", nv]),
            "h264_amf" => cmd.args(["-quality", amf]),
            _ => cmd.args(["-preset", preset]),
        };
        cmd = if quality == "custom" {
            cmd.arg("-b:v").arg(format!("{rate}k"))
        } else {
            match codec {
                "h264_nvenc" => cmd.args(["-rc","vbr","-cq",qp,"-b:v","0"]),
                "h264_qsv" => cmd.args(["-global_quality",qp]),
                "h264_amf" => cmd.args(["-rc","cqp","-qp_i",qp,"-qp_p",qp]),
                _ => cmd.args(["-crf",qp]),
            }
        };
        let (mut rx, _child) = cmd.arg(result.to_path_buf()).spawn()
            .map_err(|e| format!("无法启动 FFmpeg：{e}"))?;
        error.clear();
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(bytes) => {
                    for line in String::from_utf8_lossy(&bytes).lines() {
                        if let Some(us) = line.strip_prefix("out_time_us=")
                            .and_then(|s| s.trim().parse::<f64>().ok())
                        {
                            let _ = app.emit("export-progress", (codec, us.max(0.0) / 1e6));
                        }
                    }
                }
                CommandEvent::Stderr(bytes) if error.len() < 1200 =>
                    error.push_str(&String::from_utf8_lossy(&bytes)),
                CommandEvent::Error(message) => error = message,
                CommandEvent::Terminated(exit) => {
                    if exit.code == Some(0) {
                        return result.persist_noclobber(&output).map_err(|e| e.to_string());
                    }
                    break;
                }
                _ => {}
            }
        }
    }
    Err(format!("导出失败：{error}"))
}

#[tauri::command]
async fn scan_videos(app: tauri::AppHandle, paths: Vec<PathBuf>) -> Result<Vec<PathBuf>, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let scope = app.asset_protocol_scope();
        let mut stack: Vec<_> = paths.into_iter().rev().collect();
        let mut videos = Vec::new();
        while let Some(path) = stack.pop() {
            let Ok(meta) = path.symlink_metadata() else { continue };
            if meta.is_symlink() { continue }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 && meta.is_dir() { continue }
            }
            if meta.is_dir() {
                if let Ok(entries) = fs::read_dir(path) {
                    let mut children: Vec<_> = entries.flatten().map(|e| e.path()).collect();
                    children.sort();
                    stack.extend(children.into_iter().rev());
                }
            } else if meta.is_file() {
                let ext = path.extension().and_then(|s| s.to_str()).unwrap_or_default();
                if ["mp4","mkv","mov","avi","webm","flv","ts","m4v"].iter()
                    .any(|v| ext.eq_ignore_ascii_case(v)) && scope.allow_file(&path).is_ok()
                {
                    videos.push(path);
                }
            }
        }
        videos
    }).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn watermark_image(path: PathBuf) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or_default();
        let mime = match ext.to_ascii_lowercase().as_str() {
            "png" => "png",
            "jpg" | "jpeg" => "jpeg",
            "webp" => "webp",
            _ => return Err("不支持的图片类型".to_string()),
        };
        let data = fs::read(path).map_err(|e| e.to_string())?;
        Ok(format!("data:image/{mime};base64,{}", STANDARD.encode(data)))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_export_folder(path: PathBuf) -> Result<(), String> {
    if !path.is_absolute() || !path.is_dir() {
        return Err(format!("目录不存在或不可访问：{}", path.display()));
    }
    let manager = if cfg!(windows) {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(manager)
        .arg(path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn find_subtitle(path: PathBuf) -> Option<(String, String)> {
    tauri::async_runtime::spawn_blocking(move || {
        let stem = path.file_stem()?.to_str()?.to_lowercase();
        let mut ass = None;
        for entry in fs::read_dir(path.parent()?).ok()?.flatten() {
            let file = entry.path();
            let ext = file.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
            if !matches!(ext.as_str(), "srt" | "ass")
                || file.file_stem().and_then(|s| s.to_str()).map(str::to_lowercase).as_ref() != Some(&stem)
                || !entry.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&file) {
                let track = (entry.file_name().to_string_lossy().into_owned(), raw);
                if ext == "srt" {
                    return Some(track);
                }
                ass = Some(track);
            }
        }
        ass
    }).await.ok().flatten()
}

#[tauri::command]
async fn thumbnail(app: tauri::AppHandle, path: PathBuf, t: f64) -> Result<String,String> {
    if !path.is_absolute() || !path.is_file() || !t.is_finite() || t < 0.0 {
        return Err("无效的抽帧参数".into());
    }
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let file = dir.path().join("thumb.jpg");
    let result = app.shell().sidecar("ffmpeg").map_err(|e| e.to_string())?
        .args(["-nostdin","-v","error","-ss"]).arg(t.to_string()).arg("-i").arg(path)
        .args(["-frames:v","1","-vf","scale=144:80","-threads","1"]).arg(&file)
        .output().await.map_err(|e| e.to_string())?;
    if !result.status.success() {
        return Err(String::from_utf8_lossy(&result.stderr).into_owned());
    }
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(fs::read(file).map_err(|e| e.to_string())?)))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![thumbnail, find_subtitle, scan_videos, watermark_image, video_size, export_conflict, export_video, save_presets, open_export_folder])
        .run(tauri::generate_context!())
        .expect("启动映印失败");
}
