# 컷벤치

캐릭터 시트를 잘라 정면, 좌, 우, 뒤 같은 뷰 이름으로 저장하는 앱입니다.

## 기능

- 시트에서 컷 자동 검출, 수동 수정
- 이름표, PNG/JPG, 비율 프리셋, ZIP 또는 폴더 저장
- 화면 캡처 후 바로 시트로 사용 (Shift+F12)
- 같은 PC의 Pinokio Kandinsky ImageSR 2.0 Studio로 포함 컷 업스케일

## 실행

```bash
npm install
npm run dev
```

데스크톱 앱은 `desktop/`에서 빌드합니다. Pinokio 연동과 전역 Shift+F12는 데스크톱 실행 파일에서 동작합니다.

웹 화면에서는 브라우저 보안 때문에 내 PC의 Pinokio(`http://127.0.0.1`)에 연결되지 않습니다.
