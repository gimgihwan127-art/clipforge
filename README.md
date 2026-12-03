# ClipForge

**프리미어 프로 스타일 타임라인 편집 + 애프터 이펙트 스타일 모션그래픽**을 하나로 합친 데스크톱 영상 편집기입니다.
**MCP 서버를 내장**하고 있어서 Claude가 편집기를 직접 조작할 수 있고, 사용자는 같은 화면에서 직접 편집할 수 있습니다.
Claude가 한 작업은 화면에 바로 나타나고, 사용자가 한 작업과 같은 실행 취소 기록(Ctrl+Z)에 쌓입니다.

## 주요 기능

| 영역 | 기능 |
|---|---|
| 편집 (프리미어 스타일) | 멀티 트랙 비디오/오디오 타임라인, 드래그 이동·트리밍, 자르기 도구(C), 재생 헤드에서 분할(Ctrl+K), 리플 삭제, 스냅, 마커, 속도 조절, 오디오 분리, 트랙 숨김/음소거/잠금, 썸네일·파형 표시 |
| 모션 (애프터 이펙트 스타일) | 위치/크기/회전/불투명도/볼륨/이펙트 파라미터 **키프레임** + 이징(easeIn/Out, backOut, hold), 텍스트 레이어(외곽선·배경·자간·타자기 효과), 도형 레이어, 블렌드 모드 16종 |
| 이펙트 | 밝기, 대비, 채도, 색조, 가우시안 블러, 흑백, 세피아, 반전, 틴트, 그림자, 글로우, 비네팅, 자르기(Crop), **크로마 키** |
| 트랜지션·프리셋 | 페이드, 슬라이드(4방향), 줌, 와이프 / 켄 번즈, 팝 인, 슬라이드 인, 회전 등장, 흔들기, 타자기 |
| 분석 | FFmpeg으로 무음 구간 감지(**무음 자동 제거**), 장면 전환 감지, 음량 측정 |
| 내보내기 | MP4 (H.264/AAC), WebM (VP9), MOV. 프레임 단위로 정확하게 렌더링하며 미리보기와 결과물이 똑같습니다 |
| Claude 연동 | MCP 도구 32개. Claude가 `render_frame`으로 편집 결과를 **이미지로 직접 확인**할 수 있습니다 |

## 설치

[Releases](https://github.com/gimgihwan127-art/clipforge/releases)에서 운영체제에 맞는 설치 파일을 받으세요. FFmpeg이 함께 들어 있으므로 따로 설치할 필요가 없습니다.

- **Windows**: `ClipForge-Setup-1.0.0.exe`
  - 코드 서명이 안 된 앱이라 SmartScreen 경고가 뜨면 "추가 정보 → 실행"을 누르세요.
- **macOS**: `ClipForge-1.0.0-arm64.dmg` (Apple Silicon M1 이상)
  - 처음 실행할 때는 앱을 우클릭한 뒤 "열기"를 누르세요.
- **Linux**: `ClipForge-1.0.0-x86_64.AppImage` 또는 `.deb`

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
`get_project`, `list_capabilities`, `new_project`, `set_project_settings`, `import_media`, `analyze_media`, `add_clip`, `add_text`, `add_subtitles`, `add_shape`, `update_clip`, `split_clip`, `delete_clips`, `remove_ranges`, `duplicate_clip`, `detach_audio`, `set_keyframes`, `add_effect`, `update_effect`, `remove_effect`, `apply_preset`, `manage_tracks`, `add_marker`, `render_frame`, `seek`, `undo`, `redo`, `save_project`, `open_project`, `export_video`, `export_status`, `cancel_export`

## 단축키

| 키 | 동작 | 키 | 동작 |
|---|---|---|---|
| Space | 재생/정지 | Ctrl+K | 재생 헤드에서 분할 |
| V / C | 선택 / 자르기 도구 | Delete / Shift+Delete | 삭제 / 리플 삭제 |
| ← → | 1프레임 이동 (Shift: 1초) | Ctrl+D | 복제 |
| Ctrl+Z / Ctrl+Y | 실행 취소 / 다시 실행 | M | 마커 추가 |
| Ctrl+휠, + / − | 타임라인 줌 | \ | 전체 보기 |
| Ctrl+S / Ctrl+I / Ctrl+M | 저장 / 가져오기 / 내보내기 | S | 스냅 켜기/끄기 |

이펙트 컨트롤에서 속성 이름을 좌우로 드래그하면 값이 바뀝니다. ⏱ 스톱워치를 켜면 그 속성에 키프레임이 생깁니다.

## 개발 / 빌드

```bash
npm install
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
src/shared/    키프레임 보간·이펙트·프리셋 정의 (메인/렌더러 공용)
mcp/server.js  MCP stdio 서버 → 127.0.0.1 로컬 API (토큰 인증)
```

사용자의 UI 조작과 Claude의 MCP 호출은 모두 **같은 명령 디스패처**를 거칩니다. 그래서 두 쪽의 편집이 항상 같은 상태와 같은 실행 취소 기록을 공유합니다.
미리보기, Claude의 프레임 확인, 최종 내보내기도 모두 **같은 합성 엔진**을 쓰기 때문에 보이는 화면과 결과물이 똑같습니다.
