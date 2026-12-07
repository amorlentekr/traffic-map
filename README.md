# traffic-map

전국 도로 혼잡도 지도: ITS·도로공사·공공데이터 API와 CCTV 차량 계수로 혼잡을 수치화

## 1단계 (현재): 공식 속도·차선별 검지기 기반 전국 지도

| 데이터 | 출처 | 쓰임 |
|---|---|---|
| 전국 링크 속도 (약 38만 구간, 5분 갱신) | 국토교통부 ITS 교통소통정보 | 혼잡지수 |
| 차선별 교통량·속도·점유율 (VDS 약 9,800곳) | 국토교통부 ITS 차량검지정보 | 차로당 통과 대수 |
| 고속도로 구간 실시간 교통량·등급 | 한국도로공사 | 교차 확인 |
| 도로 형상·차로 수·제한속도 | ITS 표준노드링크 | 지도, 차로 정규화 |

### 혼잡지수 (0-100)

`혼잡지수 = 100 × (1 − 현재 속도 ÷ 자유 속도)`

- 자유 속도는 구간별 **평소 85퍼센타일 속도**(수집 이력 24회 이상)를 씁니다.
- 이력이 쌓이기 전에는 제한속도 기반 임시값을 씁니다: 고속국도 1.0배, 도시고속 0.95배, 일반국도 0.85배, 그 외 신호 도로 0.7배.
- 구간: 원활 0-29, 서행 30-49, 지체 50-69, 정체 70-100. 도로용량편람(KHCM)의 서비스수준(LOS)과는 다른 자체 지표입니다.
- 고속·도시고속에서 2km/h 이하는 공사 통제나 검지 오류일 수 있어 "검증 필요"로 표시하고 정체 순위에서 뺍니다.
- VDS 값 -1은 검지 오류 코드라 결측으로 처리합니다.

## 실행

```bash
cp .env.example .env          # 키 입력 (Git에 올라가지 않음)
# 1) data/nodelink_YYYYMMDD/extracted 에 표준노드링크 SHP 압축 해제 후
npm run build:geo             # 도로 형상 타일 생성
npm run collect               # API 3회 호출(ITS 소통·VDS, 도로공사) 후 지수 계산
npm run collect -- --offline  # 호출 없이 마지막 수집본으로 다시 계산
npm run baseline              # 이력으로 구간별 평소 속도 계산
npm run serve                 # http://localhost:8787
```

## 공개 주소

- https://traffic-map-gold.vercel.app (Vercel amorlente 팀, 정적 배포)
- 갱신: `npm run publish` = 수집(API 3회) 후 `web/` 배포. 토큰은 `.env`의 `VERCEL_TOKEN`

## 호출 한도

- ITS 운영키는 월 1,000건입니다. `collect`는 서비스별 월 호출 수를 `data/derived/calls.json`에 세고 950건에서 멈춥니다 (`--force`로 무시).
- 한 번 수집하면 ITS 소통 1건, VDS 1건, 도로공사 1건이 쓰입니다. 1시간마다 수집하면 월 약 744건입니다.

## 데이터 출처 표기

국토교통부 국가교통정보센터(ITS), 한국도로공사, 지도: OpenFreeMap · OpenMapTiles · © OpenStreetMap contributors

## 다음 단계

- 2단계: 고정형 CCTV 차로별 계수 (ITS CCTV, UTIC 승인 후 도심)
- 3단계: 신호 연동 교차로 지표 (서울 T-Data, 행안부 실시간 신호)
