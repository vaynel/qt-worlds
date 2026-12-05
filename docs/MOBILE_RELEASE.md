# QT 월드 모바일 앱 출시 준비

웹 배포본의 매니페스트, 192·512픽셀 아이콘과 마스크용 아이콘, 서비스 워커, 개인정보처리방침과 이용약관이 모두 HTTP 200으로 응답했다. 아이콘 크기도 선언과 일치했다.

첫 목표는 안드로이드폰과 아이폰으로 같은 월드에 들어가 서로의 아바타를 보고, 다른 앱을 다녀와도 모닥불에서 다시 만나는 것이다. 1단계의 웹 앱 확인과 안드로이드 개발 APK 설치는 스토어 계정 결제 전에 할 수 있다. iOS 앱 프로젝트 생성과 양쪽 스토어 등록은 후속 작업이다.

## 1. 두 기기에서 오늘 확인할 것

저장소 루트에서 아래 명령으로 웹 앱 자산과 로컬 빌드 도구를 점검한다. 어느 기기에서 어떤 동작이 달랐는지 OS 버전과 함께 기록하면 이후 앱 빌드와 비교할 수 있다.

```sh
node client/scripts/mobile-preflight.mjs
```

| 기기 | 시작하는 방법 | 성공 기준 |
| --- | --- | --- |
| 아이폰 | Safari에서 [QT 월드](https://qt.log2u.me)를 열고 공유 메뉴에서 ‘홈 화면에 추가’를 고른다. ‘웹 앱으로 열기’ 옵션이 보이면 켠다. | 홈 화면 아이콘으로 실행하면 손님 입장 → 오늘의 말씀 → 다시 월드로 돌아오기가 된다. |
| 안드로이드폰 | Chrome에서 같은 주소를 열고 메뉴에서 ‘앱 설치’ 또는 ‘홈 화면에 추가’를 고른다. | 홈 화면 아이콘으로 실행한 뒤 아이폰의 아바타가 보인다. 앱을 잠시 나갔다가 돌아와도 같은 월드에 재접속한다. |

두 기기에서 세로·가로로 칠판을 열고, 슬로프에서 터치 조향을 해 본다. 이어서 모닥불에서 마이크 허용·거절, 앱 전환 뒤 재접속, 찬양의 근거리 소리와 영역 밖 정지를 확인한다. 계정 기능은 테스트용 계정으로 로그인한 뒤 이전 묵상이 보이는지 확인한다. 이 단계의 결과는 설치형 웹 앱(PWA)의 기준값이다. 나중에 설치한 APK와 Xcode 앱에서도 같은 동선을 확인한다.

Mac에서는 다음 명령으로 macOS, Xcode, iOS SDK, 설치한 시뮬레이터를 확인한다. Xcode에서 iPhone 시뮬레이터를 준비한 다음 Simulator의 Safari에서도 손님 입장을 시험할 수 있다. Android SDK의 Platform-Tools가 설치된 컴퓨터에서는 USB 디버깅을 켠 테스트폰을 연결한 뒤 `adb get-state` 결과가 `device`인지 본다.

```sh
sw_vers -productVersion
xcodebuild -version
xcrun --sdk iphoneos --show-sdk-version
xcrun simctl list devices available
```

## 2. 첫 앱 빌드에서 재사용할 부분

웹은 이미 독립 실행용 [매니페스트](../client/public/manifest.json), 일반·마스크용 아이콘, [서비스 워커](../client/sw/sw.js)를 갖췄다. 현재 [HTTP 요청](../client/src/net/api.ts)은 같은 출처의 쿠키로 인증하며, [실시간 연결](../client/src/net/NetClient.ts)은 현재 호스트의 `/ws`에 연결한다. 앱에서도 기존 계정과 웹 이용자가 같은 월드를 공유해야 한다.

### Android 개발 APK

[안드로이드 프로젝트](../android)는 Google의 Android Browser Helper로 기기의 브라우저에서 월드 입구(`https://qt.log2u.me/`)를 연다. 홈 아이콘으로 시작하며 외부 링크는 휴대폰의 브라우저에서 처리한다. 웹 버전과 같은 주소로 접속하므로 같은 브라우저 프로필을 사용하면 기존 로그인과 월드가 이어진다. 첫 실기기 테스트에는 Android 7.0 이상 테스트폰과 TWA를 지원하는 최신 브라우저를 사용한다. [Android Browser Helper](https://github.com/GoogleChrome/android-browser-helper) · [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity/overview)

#### Windows에서 빌드하고 휴대폰에서 실행하기

1. Windows에 Git과 Android Studio를 설치한다. Android Studio의 **SDK Manager**에서 **Android SDK Platform 36**, **Android SDK Build-Tools 35.0.0**, **Android SDK Platform-Tools**를 설치한다. Build-Tools의 세부 버전은 **Show Package Details**에서 선택한다. [Android Studio 받기](https://developer.android.com/studio) · [SDK Manager 안내](https://developer.android.com/studio/intro/update#sdk-manager)
2. PowerShell을 열어 아래 명령으로 프로젝트를 받고 APK를 빌드한다. 이미 받은 프로젝트는 저장소 루트에서 `git pull --ff-only`로 업데이트한 뒤 마지막 명령을 실행한다. 웹 서버는 기존 QT 월드에 연결하므로 PC에서 별도로 띄울 필요가 없다.

```powershell
git clone https://github.com/vaynel/qt-worlds.git
cd qt-worlds
powershell -NoProfile -ExecutionPolicy Bypass -File .\android\build.ps1
```

빌드가 끝나면 표시되는 `android\app\build\outputs\apk\debug\app-debug.apk`가 설치 파일이다. 첫 빌드는 인터넷에서 Gradle과 라이브러리를 내려받는다. 스크립트는 기본 설치된 Android Studio의 JBR과 SDK를 찾는다. 다른 위치에 설치했다면 PowerShell의 `$env:JAVA_HOME`을 JDK 17 또는 21 폴더로, `$env:ANDROID_HOME`을 SDK Manager에 표시된 **Android SDK Location**으로 설정한다. Android Studio에서는 저장소의 `android` 폴더를 열고 연결한 기기를 선택한 뒤 **Run ▶**을 눌러도 된다.

3. 폰의 개발자 옵션에서 **USB 디버깅**을 켠다. 데이터 전송이 가능한 USB 케이블로 폰 한 대를 연결하고, 폰의 디버깅 허용 창을 승인한다. 저장소 루트에서 다음 명령을 실행하면 빌드, 설치, 홈 아이콘에 해당하는 앱 실행까지 진행한다.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\android\build.ps1 -Run
```

전에 받은 APK와 PC에서 만든 APK의 서명이 다르면 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`이 표시된다. 기존 테스트 앱을 교체해도 될 때에만 폰에서 **QT 월드**를 직접 삭제하고 `-Run`을 다시 실행한다. 삭제하면 해당 앱의 로컬 데이터도 제거된다. 이후 같은 PC의 디버그 서명으로는 기존 앱 위에 업데이트할 수 있다.

4. 아이콘을 눌렀는데 월드가 뜨지 않으면, USB를 연결한 상태에서 한 번 더 눌러 증상을 재현한 뒤 아래 명령을 실행한다. 폰에 기록된 QT 월드의 브라우저 실행 문제와 최근 AndroidRuntime 비정상 종료 기록을 표시한다. 기록이 없으면 `-Run`에 출력된 실행 결과와 폰에서 보인 화면(즉시 홈 복귀, 빈 화면, 브라우저 안내 등)을 함께 확인한다.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\android\build.ps1 -Logs
```

#### macOS · Linux에서 빌드하기

1. JDK 17과 Android SDK를 준비한다. Android Studio의 SDK Manager에서 Android SDK Platform 36, Build-Tools 35.0.0, Platform-Tools를 설치한다. 터미널 빌드에서는 `ANDROID_HOME`에 SDK 경로를 지정하거나 Android Studio에서 [android](../android) 폴더를 프로젝트로 연다.
2. 저장소 루트에서 아래 명령을 실행하면 `android/app/build/outputs/apk/debug/app-debug.apk`가 생긴다. USB 디버깅을 켠 기기 한 대를 연결하고 폰에서 연결을 승인한 뒤 설치한다.

```sh
cd android
./gradlew :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

3. 앱 목록에서 **QT 월드**를 열고 손님으로 입장한다. 브라우저 주소 표시줄이 보이는 개발 빌드에서도 월드가 열려야 한다. 다른 기기의 아바타, 휴대폰 가로 회전, 모닥불 마이크와 찬양을 확인한다. 구글 로그인을 선택해 월드로 돌아오는지, 앱을 바꿨다가 돌아와도 다시 연결되는지 실기기로 확인한다.
4. 개발 빌드 ID는 `me.log2u.qt.worlds.debug`이고 출시 후보 ID는 `me.log2u.qt.worlds`이다. 전체 화면 TWA로 전환하려면 사이트의 `/.well-known/assetlinks.json`에 해당 패키지와 설치본의 서명 인증서 SHA-256 지문을 게시해야 한다. 개발 서명 검증은 테스트 도메인을 준비한 뒤 진행하고, 라이브에는 확정한 출시 ID와 Google Play의 **앱 서명 인증서** 지문을 사용한다. [Android Digital Asset Links](https://developer.android.com/training/app-links/configure-assetlinks)

### iOS 개발 빌드

**iOS · Xcode와 WebKit.** 첫 개발 빌드는 QT 월드 도메인을 여는 WKWebView에서 손님 입장, WebGL, 멀티플레이 복귀와 터치 조작을 검증한다. 시뮬레이터 다음에는 Xcode에서 무료 Apple Account의 Personal Team과 연결한 아이폰을 선택해 개발 서명으로 실행한다. TestFlight 배포에는 Apple Developer Program 등록이 필요하다. 스토어용 앱에서는 iOS의 시스템 인증과 마이크 권한 안내를 연결하고, 앱을 다시 열었을 때 월드로 돌아오는 동작까지 보여 준다. 단순 웹 포장에 관한 심사 지침 4.2도 이 과정에서 검토한다. [Apple 개발자 계정 안내](https://developer.apple.com/help/account/basics/about-your-developer-account) · [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/#minimum-functionality)

**iOS 로그인은 별도 구현한다.** 현재 Google 로그인은 브라우저 전체를 서버 콜백으로 되돌린다. Google 인증은 시스템 인증 창에서 진행하고, 앱이 돌아올 때 시작한 요청과 연결된 짧은 수명의 일회용 코드를 서버에서 한 번 교환해 월드의 웹 세션을 발급하는 방식을 검토한다. Safari와 WKWebView는 로그인 쿠키를 자동으로 공유한다고 가정할 수 없다. 로그인 완료·취소·재실행·로그아웃과 기존 묵상 복구를 실기기에서 확인한다. 향후 웹 파일을 앱에 번들로 넣으면 로컬 출처가 달라지므로 HTTP 주소, 세션, WebSocket 경로도 함께 설계한다. [Apple 시스템 웹 인증](https://developer.apple.com/documentation/authenticationservices/aswebauthenticationsession) · [Google OAuth 정책](https://developers.google.com/identity/protocols/oauth2/policies)

## 3. 테스터에게 배포하기 전

- **계정과 콘텐츠** · iOS의 Google 회원 로그인에는 심사 지침 4.8의 동등한 로그인 요건을 검토하고, QT 월드에서는 Apple로 로그인을 우선 후보로 둔다. 이메일을 숨긴 이용자도 기존 묵상을 보존할 수 있도록 계정 연결을 설계한다. 양쪽 앱에서 약관 동의와 설정 → 계정 → 회원 탈퇴까지 시험한다. Google Play에 제출할 웹 링크에서도 앱을 재설치하지 않고 삭제를 요청할 수 있어야 한다. [Apple 로그인 심사 지침](https://developer.apple.com/app-store/review/guidelines/#login-services) · [Play 계정 삭제](https://support.google.com/googleplay/android-developer/answer/13327111)
- **이용자 보호** · 도서관 글·편지와 모닥불 음성에는 이미 신고 기능이 있다. 공개 칠판·채팅·음성을 포함해 부적절한 콘텐츠 처리, 앱 안에서 이용자 신고·차단, 운영자 연락 및 신고 대응을 실제 이용 동선으로 검증한다. 익명 글의 작성자는 계속 보호한다. 신고용 예시는 테스트 환경에서 만든다. [Apple 사용자 콘텐츠 지침](https://developer.apple.com/app-store/review/guidelines/#user-generated-content) · [Google Play 사용자 콘텐츠 정책](https://support.google.com/googleplay/android-developer/answer/9876937)
- **찬양과 알림** · 첫 세 곡을 기기마다 재생해 임베드 허용, 플레이어 표시 크기와 조작, 거리별 음량, 앱을 떠났을 때 정지를 확인한다. iOS 홈 화면 웹 앱의 Web Push와 네이티브 앱 푸시는 별도 전달 경로다. 네이티브 첫 버전에 알림을 포함한다면 실제 기기의 권한 요청부터 알림을 눌러 해당 화면으로 돌아오기까지 검증한다. [YouTube 임베드 최소 요건](https://developers.google.com/youtube/terms/required-minimum-functionality) · [YouTube 개발자 정책](https://developers.google.com/youtube/terms/developer-policies) · [WebKit의 홈 화면 Web Push](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
- **스토어 자료와 순서** · 운영자가 공개할 앱 이름, 양쪽 식별자, 배포 주체를 확정한다. 실제 기기 스크린샷, 앱 아이콘, 개인정보 처리방침·지원 링크, 콘텐츠 등급과 수집 데이터 신고를 준비한다. 양쪽 실기기 개발 빌드 통과 후 Apple Developer Program으로 TestFlight 내부 테스트를 시작하고, Google Play에는 서명한 AAB를 내부 테스트 트랙에 올린다. 2023년 11월 13일 이후 만든 Play 개인 계정은 프로덕션 신청 전에 12명 이상이 14일 연속 참여한 비공개 테스트 요건도 확인한다. 제출 시점에 SDK 요건을 다시 확인한다. [TestFlight](https://developer.apple.com/testflight/) · [Apple 제출 요건](https://developer.apple.com/support/upcoming-requirements/) · [Play 개인 계정 테스트](https://support.google.com/googleplay/android-developer/answer/14151465) · [Play 대상 API](https://developer.android.com/google/play/requirements/target-sdk)
