import {apg, dale, krds, tds, topic} from './sources';

export const button = topic('Button', /\b(?:icon)?button\b|(?<!라디오\s*|토글\s*)버튼/i,
  dale('Button','저장·제출처럼 사용자가 실행할 작업을 설명합니다.'),
  krds('버튼','05_02','동작을 예측할 수 있는 레이블과 접근 가능한 이름을 제공합니다. 아이콘만 보이는 버튼도 이름이 필요합니다.'),
  tds('Button','처리 중임을 알리는 로딩 상태와 조작할 수 없는 비활성 상태를 구분합니다.'));

export const skeleton = topic('Skeleton', /\bskeleton\b|스켈레톤/i,
  dale('Skeleton','자리 표시자 자체는 장식입니다. 불러오는 중이라는 안내는 콘텐츠 영역에서 따로 제공합니다.'),
  tds('Skeleton','데이터가 도착하기 전 콘텐츠의 배치를 임시로 보여 주는 예입니다.'));

export const components = [button,skeleton,
  topic('Link', /\blink\b|링크/i,
    dale('Link','다른 위치로 이동하는 링크와 작업을 실행하는 버튼을 구분합니다.'),
    krds('링크','05_01','다른 서비스, 다른 화면, 같은 화면의 특정 영역으로 이동하는 경우를 구분합니다.')),
  topic('Dialog', /\b(?:(?:alert|confirm)?dialog|modal)\b|모달|대화\s*(?:상자|창)|다이얼로그|aria-modal/i,
    krds('모달','04_05','열려 있는 동안 배경과 상호작용하지 않습니다. 여는 시점의 초점 이동과 닫은 뒤 초점 복귀를 설명합니다.'),
    tds('Dialog','알림을 확인하는 경우와 확인·취소를 선택하는 경우를 구분합니다.','Dialog/dialog'),
    apg('Dialog','dialog-modal','모달 내부로 초점이 이동합니다. Tab 이동 범위, Escape로 닫기, 처음 초점을 둘 대상의 조건을 확인합니다.')),
  topic('Accordion', /\baccordion\b|아코디언|펼침|접힘|aria-expanded/i,
    krds('아코디언','04_07','헤더와 패널을 구분하고 펼침·접힘 상태를 나타내는 아이콘을 설명합니다.'),
    apg('Accordion','accordion','헤더 버튼의 aria-expanded는 연결된 패널의 표시 여부입니다. Enter와 Space 조작을 설명합니다.')),
  topic('Tabs', /\btabs?\b(?!\s*키)|탭(?!\s*키)|aria-selected/i,
    krds('탭','04_10','같은 영역에서 서로 다른 콘텐츠를 전환합니다.'),
    apg('Tabs','tabs','방향키로 초점을 옮길 때 자동으로 탭을 선택하는 경우와 Space·Enter로 선택을 확정하는 경우를 구분합니다.')),
  topic('Avatar', /\bavatar\b|아바타/i,
    dale('Avatar','이미지가 없을 때 이름의 이니셜이나 기본 아이콘을 대신 보여 주는 예입니다.')),
  topic('Card', /\bcard\b|카드/i,
    dale('Card','정보만 보여 주는 카드와 링크로 이동하는 카드를 구분합니다.')),
  topic('Icon', /\bicon\b|아이콘/i,
    dale('Icon','정보를 함축해 전달하는 그래픽 기호입니다.')),
  topic('Tag', /\btag\b|태그/i,
    dale('Tag','속성·상태 표시와 링크 이동·제거처럼 조작할 수 있는 경우를 구분합니다.'),
    krds('태그','06_04','콘텐츠 분류를 보여 주거나 목록에 적용된 선택 조건을 나타냅니다.')),
  topic('Badge', /\bbadge\b|배지|뱃지/i,
    krds('배지','04_06','컴포넌트 주변의 짧은 문자나 숫자로 분류·상태 등의 정보를 표시합니다.')),
];
