# ClipForge

**프리미어 프로 스타일 타임라인 편집 + 애프터 이펙트 스타일 모션그래픽**을 하나로 합친 데스크톱 영상 편집기입니다.
**MCP 서버를 내장**하고 있어서 Claude가 편집기를 직접 조작할 수 있고, 사용자는 같은 화면에서 직접 편집할 수 있습니다.
Claude가 한 작업은 화면에 바로 나타나고, 사용자가 한 작업과 같은 실행 취소 기록(Ctrl+Z)에 쌓입니다.

## 주요 기능

| 영역 | 기능 |
|---|---|
| 편집 (프리미어 스타일) | 멀티 트랙 비디오/오디오 타임라인, 드래그 이동·트리밍, 자르기 도구(C), **리플·롤·슬립·슬라이드 도구**, 재생 헤드에서 분할(Ctrl+K), 리플 삭제, **인/아웃 점과 리프트·추출**, **JKL 셔틀**, **복사/붙여넣기와 속성 붙여넣기**, **클립 사용/해제**, 스냅, 색상·메모가 있는 마커, 속도 조절, **프레임 고정·역재생·시간 리매핑**, 오디오 분리, 트랙 숨김/음소거/잠금, 썸네일·파형 표시 |
| 모션 (애프터 이펙트 스타일) | 위치/크기/회전/불투명도/**기준점**/볼륨/팬/이펙트 파라미터 **키프레임** + 이징 14종과 **cubic-bezier 곡선**, **익스프레션**(`wiggle`, `loopOut`, `time` 등), **마스크**(사각형·타원·패스, 페더·반전·더하기/빼기/교차, 키프레임), **트랙 매트**(알파/루마, 반전), **부모 연결과 널 오브젝트**, **조정 레이어**, 텍스트 레이어(외곽선·배경·자간·타자기 효과)와 **글자별 텍스트 애니메이터** 7종, 도형 레이어(사각형·원·**다각형·별**, **그라디언트 채우기**), 단색 레이어, 블렌드 모드 16종 |
| 이펙트 | **Lumetri 색보정**(노출·대비·하이라이트·섀도·화이트·블랙·색온도·색조·활기·채도), **레벨**, 밝기, 대비, 채도, 색조, 가우시안 블러, **샤픈**, 흑백, 세피아, 반전, 틴트, **채우기**, 그림자, 글로우, 비네팅, **노이즈**, **포스터라이즈**, **모자이크**, **RGB 분리**, **웨이브 워프**, **미러**, **그라디언트 램프**, 자르기(Crop), **크로마 키**, **LUT(.cube)** |
| 플러그인·외부 소스 | **OpenFX 플러그인** 호스트, **LUT** 색보정, **Lottie**(.json) 애니메이션 가져오기 ([아래 설명](#플러그인-lut-lottie)) |
| 트랜지션·프리셋 | 페이드, 슬라이드(4방향), 줌, 와이프 / 켄 번즈, 팝 인, 슬라이드 인, 회전 등장, 흔들기, 타자기 |
| 분석 | FFmpeg으로 무음 구간 감지(**무음 자동 제거**), 장면 전환 감지, 음량 측정 |
| 오디오 | 볼륨·**팬** 키프레임, **저음/고음 EQ**, **노멀라이즈**(최대 피크 맞춤) |
| 자막 | **SRT/VTT 자막 가져오기**, 텍스트 트랙을 **SRT/VTT로 내보내기** |
| 내보내기 | MP4 (H.264/AAC), WebM (VP9), MOV, **GIF**, **MP3·WAV**(오디오만), **PNG·JPG 프레임**. 전체/선택 범위/**인·아웃 구간**. 프레임 단위로 정확하게 렌더링하며 미리보기와 결과물이 똑같습니다 |
| Claude 연동 | MCP 도구 45개. Claude가 `render_frame`으로 편집 결과를 **이미지로 직접 확인**할 수 있습니다 |

## 설치

[Releases](https://github.com/gimgihwan127-art/clipforge/releases)에서 운영체제에 맞는 설치 파일을 받으세요. FFmpeg이 함께 들어 있으므로 따로 설치할 필요가 없습니다.

- **Windows**: `ClipForge-Setup-1.2.0.exe`
  - 코드 서명이 안 된 앱이라 SmartScreen 경고가 뜨면 "추가 정보 → 실행"을 누르세요.
- **macOS**: `ClipForge-1.2.0-arm64.dmg` (Apple Silicon M1 이상)
  - 처음 실행할 때는 앱을 우클릭한 뒤 "열기"를 누르세요.
- **Linux**: `ClipForge-1.2.0-x86_64.AppImage` 또는 `.deb`

## Claude 연결

1. ClipForge를 실행하고 상단 **Claude** 버튼(또는 메뉴 Claude → Claude 연결 설정)을 누릅니다.
2. 다음 중 하나로 연결합니다.
   - **Claude Desktop**: **"Claude Desktop에 자동 등록"**을 누른 뒤 Claude Desktop을 완전히 종료했다가 다시 실행합니다.
   - **Claude Code**: 대화상자에 나온 `claude mcp add clipforge ...` 명령을 터미널에서 실행합니다.
3. Claude에게 이렇게 요청해 보세요.
   > "ClipForge에서 D:/촬영/인터뷰.mp4를 불러와서 무음 구간을 잘라내고, 처음 3초에 '인터뷰 하이라이트' 제목을 타자기 효과로 넣고, 배경음악 music.mp3를 볼륨 30%로 깔고 끝에 페이드 아웃한 다음 바탕화면에 내보내줘"

ClipForge가 꺼져 있으면 MCP 서버가 자동으로 앱을 실행합니다.

수동으로 설정하려면 `claude_desktop_config.json`에 아래 내용을 넣으세요. 앱의 연결 대화상자에 실제 경로가 표시됩니다.

```json
{
  "mcpServers": {
    "clipforge": {
      "command": "C:\\Users\\<사용자>\\AppData\\Local\\Programs\\ClipForge\\ClipForge.exe",
      "args": ["C:\\Users\\<사용자>\\AppData\\Local\\Programs\\ClipForge\\resources\\mcp\\clipforge-mcp.js"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

### MCP 도구 목록
`get_project`, `list_capabilities`, `new_project`, `set_project_settings`, `import_media`, `analyze_media`, `add_clip`, `add_text`, `add_subtitles`, `add_shape`, `update_clip`, `split_clip`, `delete_clips`, `remove_ranges`, `duplicate_clip`, `detach_audio`, `set_keyframes`, `add_effect`, `update_effect`, `remove_effect`, `list_plugins`, `set_plugin_folders`, `apply_preset`, `manage_tracks`, `add_marker`, `update_marker`, `trim_edit`, `set_in_out`, `lift_extract`, `time_remap`, `set_expression`, `manage_mask`, `add_layer`, `paste_attributes`, `subtitles_file`, `normalize_audio`, `render_frame`, `seek`, `undo`, `redo`, `save_project`, `open_project`, `export_video`, `export_status`, `cancel_export`

## 플러그인, LUT, Lottie

애프터 이펙트·프리미어 전용 플러그인(`.aex`, `.prm`)은 어도비 프로그램 안에서만 동작하도록 만들어져 있어서 다른 프로그램이 불러올 수 없습니다. 대신 업계 표준 형식 세 가지를 지원합니다.

| 형식 | 쓰임 | 사용 방법 |
|---|---|---|
| **OpenFX 플러그인** (`.ofx.bundle`) | DaVinci Resolve, Nuke, Vegas, Natron 등이 쓰는 표준 플러그인. Boris FX, RE:Vision, NewBlue 등 상당수 업체가 AE용과 같은 이펙트를 OpenFX로도 판매합니다 | 플러그인을 설치하면 **이펙트 탭 → OpenFX 플러그인**에 나타납니다. 클립에 끌어다 놓거나 클릭해 적용하고, 숫자 파라미터는 키프레임을 줄 수 있습니다 |
| **LUT** (`.cube`, 3D·1D) | 프리미어 Lumetri, 애프터 이펙트, 리졸브에서 쓰는 색보정 프리셋 | 이펙트 목록의 **LUT (.cube)** 를 클릭하고 파일을 고릅니다. 강도(%)는 키프레임 가능 |
| **Lottie** (`.json`) | 애프터 이펙트에서 Bodymovin/LottieFiles로 내보낸 모션그래픽 | 일반 미디어처럼 **가져오기**. 투명 배경 비디오 클립처럼 타임라인에 올라갑니다 |

**OpenFX 플러그인 위치**: Windows `C:\Program Files\Common Files\OFX\Plugins`, macOS `/Library/OFX/Plugins`, Linux `/usr/OFX/Plugins`, 그리고 `OFX_PLUGIN_PATH` 환경 변수. 다른 폴더는 이펙트 탭의 **폴더** 버튼으로 추가합니다.

- 플러그인은 **별도 프로세스**에서 실행됩니다. 플러그인이 충돌해도 편집기는 꺼지지 않고, 반복해서 충돌하는 플러그인은 그 실행 동안 자동으로 꺼집니다.
- 지원 범위: Filter/General 컨텍스트의 이미지 이펙트, 8비트·32비트 float, CPU 렌더링. 생성기·트랜지션 플러그인, 화면 위 조작 핸들(오버레이), GPU 전용 렌더링은 아직 지원하지 않습니다.
- 상용 플러그인은 각 업체의 라이선스 정책에 따라 지원 호스트 목록에 없는 프로그램에서는 동작을 거부하거나 워터마크를 넣을 수 있습니다.
- Claude는 `list_plugins`로 설치된 플러그인과 파라미터를 확인한 뒤 `add_effect`(type `ofx`)로 적용합니다.

## 단축키

| 키 | 동작 | 키 | 동작 |
|---|---|---|---|
| Space | 재생/정지 | Ctrl+K | 재생 헤드에서 분할 |
| V / C | 선택 / 자르기 도구 | Delete / Shift+Delete | 삭제 / 리플 삭제 |
| ← → | 1프레임 이동 (Shift: 1초) | Ctrl+D | 복제 |
| Ctrl+Z / Ctrl+Y | 실행 취소 / 다시 실행 | M | 마커 추가 |
| Ctrl+휠, + / − | 타임라인 줌 | \ | 전체 보기 |
| Ctrl+S / Ctrl+I / Ctrl+M | 저장 / 가져오기 / 내보내기 | S | 스냅 켜기/끄기 |
| J / K / L | 역방향 / 정지 / 정방향 셔틀 (누를수록 빠르게) | B / N / Y / U | 리플 / 롤 / 슬립 / 슬라이드 도구 |
| I / O | 인 점 / 아웃 점 (Alt+X 지우기) | ; / ' | 인·아웃 구간 리프트 / 추출 |
| Ctrl+C / Ctrl+V | 클립 복사 / 재생 헤드에 붙여넣기 | Ctrl+Alt+V | 속성 붙여넣기 |
| Shift+E | 클립 사용/해제 | Alt+드래그 (리플 도구) | 모든 트랙에 리플 |

이펙트 컨트롤에서 속성 이름을 좌우로 드래그하면 값이 바뀝니다. ⏱ 스톱워치를 켜면 그 속성에 키프레임이 생기고, `=` 버튼으로 익스프레션(예: `wiggle(2, 20)`, `value + time*45`, `loopOut("pingpong")`)을 넣을 수 있습니다.

**알아둘 점**: 시간 리매핑·역재생·프레임 고정 구간은 소리가 나지 않습니다. 부모 연결은 위치·회전·크기를 따라가며(불투명도는 제외), 모션 블러·3D 레이어/카메라·중첩 시퀀스는 아직 지원하지 않습니다.

## 개발 / 빌드

```bash
npm install
npm run build:native # OpenFX 호스트 애드온 빌드 (C++ 컴파일러 필요, 없으면 OpenFX 없이 동작)
npm start            # 개발 모드로 실행
npm run dist:win     # Windows 설치 파일 (release/)
npm run dist:mac     # macOS dmg (macOS에서 실행)
npm run dist:linux   # Linux AppImage + deb
```

`main` 브랜치에 push하면 GitHub Actions(`.github/workflows/build.yml`)가 세 운영체제용 설치 파일을 빌드해서 `v<package.json 버전>` Release에 올립니다. 새 버전을 내려면 `package.json`의 `version`을 올리세요.

## 구조

```
src/main/      Electron 메인 프로세스: 프로젝트 상태·실행 취소 기록(project.js), 명령 디스패처(main.js),
               로컬 API 서버(server.js), FFmpeg 분석(media.js), 디코더(decoder.js), 인코더(exporter.js)
src/renderer/  UI: 타임라인, 인스펙터, 프로그램 모니터, 합성 엔진(compositor.js), 내보내기 루프(export.js)
               OpenFX 플러그인 관리(ofx.js)와 격리 실행 프로세스(ofx-worker.js), LUT 파서(lut.js)
src/renderer/plugins.js  LUT 적용, Lottie 렌더링, OpenFX 처리 경로
src/shared/    키프레임 보간·이펙트·프리셋 정의 (메인/렌더러 공용)
native/ofxhost OpenFX 호스트 (C++ Node-API 애드온, OpenFX 헤더는 BSD 라이선스)
mcp/server.js  MCP stdio 서버 → 127.0.0.1 로컬 API (토큰 인증)
```

사용자의 UI 조작과 Claude의 MCP 호출은 모두 **같은 명령 디스패처**를 거칩니다. 그래서 두 쪽의 편집이 항상 같은 상태와 같은 실행 취소 기록을 공유합니다.
미리보기, Claude의 프레임 확인, 최종 내보내기도 모두 **같은 합성 엔진**을 쓰기 때문에 보이는 화면과 결과물이 똑같습니다.
