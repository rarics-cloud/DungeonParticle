# 던전 파티클 검증 스크립트

게임 파일(`index.html`) 밖에서 핵심 수치와 동작을 자동 검증하는 로컬 도구다.
패치 전후로 돌려 회귀를 잡는 용도이며, 게임 배포에는 포함되지 않는다.

## 실행

```bash
cd verify
npm install   # 최초 1회 (jsdom)
node verify.js                  # git origin/main 최신본 검증
node verify.js ../index.html    # 지정 파일 검증
```

전부 통과하면 종료 코드 0, 하나라도 실패하면 1이다.

## 검증 항목

- 인라인 JS 문법, 버전 배지 상수·런타임 일치
- jsdom 로딩 오류 0건 (캔버스·오디오 스텁 사용)
- 주요 모드 진입(tutorial/horde/boss_rush/adventure) + update/draw
- 전 몹·보스 스폰, 핵심 능력치 기준값
- 스킬 피해 핵심 수치(마검 볼트 분배 합, 공통 배율, damageEnemy 정확도)
- 보스 패턴 판정 핵심(히드라 reach, 부위 분리 렌더 함수, 패턴 선택)
- 세이브 키 7종, 모험 세이브 저장·로딩 왕복, 깨진 데이터 무시

능력치 기준값은 v3.6.1 기준이다. 밸런스 패치로 수치가 바뀌면
`verify.js`의 기준값 표를 같이 갱신할 것.
