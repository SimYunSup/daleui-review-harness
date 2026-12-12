const krds = 'https://www.krds.go.kr/html/site/component/component_';
const toss = 'https://tossmini-docs.toss.im/tds-mobile/components/';

// Reviewed summaries, not live page content or requirements on DaleUI.
const topics: [RegExp, string, string, string][] = [
  [/toggle|switch|토글|스위치|켜짐|꺼짐|aria-pressed/i, 'KRDS 토글 스위치', krds+'06_07.html', '서로 배타적인 두 상태를 구분해 설명합니다.'],
  [/switch|toggle|스위치|토글|켜짐|꺼짐/i, 'TDS Switch', toss+'switch', '설정의 켜짐·꺼짐과 조작 가능 여부를 구분해 읽습니다. Toggle과 Switch를 같은 API로 가정하지 않습니다.'],
  [/checkbox|체크\s?박스|다중 선택/i, 'KRDS 체크박스', krds+'06_02.html', '여러 항목을 독립적으로 선택할 수 있는지 설명합니다.'],
  [/radio|라디오|단일 선택/i, 'KRDS 라디오 버튼', krds+'06_01.html', '다른 항목을 선택하면 기존 선택이 해제되는지 설명합니다.'],
  [/button|버튼|클릭/i, 'KRDS 버튼', krds+'05_02.html', '레이블에서 실행할 동작을 알 수 있는지 살핍니다.'],
  [/button|버튼/i, 'TDS Button', toss+'button', '크기나 형태처럼 바꾸는 속성 가까이에 사용 예제를 둡니다.'],
  [/modal|dialog|모달|대화상자|다이얼로그/i, 'KRDS 모달', krds+'04_05.html', '창이 열리는 동안 배경과 상호작용할 수 있는지 설명합니다.'],
  [/dialog|modal|모달|대화상자|다이얼로그/i, 'TDS Dialog', toss+'Dialog/dialog', '알림을 전달하는 경우와 확인·취소를 선택하는 경우를 구분합니다.'],
  [/textarea|여러 줄/i, 'KRDS 텍스트 영역', krds+'09_02.html', '여러 줄을 입력하는 용도와 레이블을 설명합니다.'],
  [/textfield|input|입력/i, 'KRDS 텍스트 입력 필드', krds+'09_03.html', '한 줄 입력 예시와 입력 대상을 알려 주는 레이블을 구분합니다.'],
  [/input|checkbox|radio|checked|value|제어|초깃값|초기값|입력란/i, 'React 한국어 input', 'https://ko.react.dev/reference/react-dom/components/input', '현재 값과 초기값, 체크 여부와 제출 값을 구분합니다.'],
  [/오류|에러|유효성|invalid|error/i, 'KRDS 오류', 'https://www.krds.go.kr/html/site/global/global_07.html', '사전 경고와 발생한 오류를 구분하고 사용자가 작업을 계속할 방법을 설명합니다.'],
  [/\bform\b|입력폼|입력 양식|제출/i, 'KRDS 입력폼', 'https://www.krds.go.kr/html/site/global/global_08.html', '양식 전체의 목적과 개별 입력 항목의 설명을 구분합니다.'],
];

export function referencesFor(file:string, text:string) {
  // Prioritize the component over incidental mentions in long usage examples.
  return topics.flatMap(([pattern,title,url,note]) => {
    const priority = pattern.test(file) ? 2 : pattern.test(text) ? 1 : 0;
    return priority ? [{priority,title,url,note}] : [];
  }).sort((a,b)=>b.priority-a.priority).slice(0,6).map(({title,url,note})=>({title,url,note}));
}
