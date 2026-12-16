import {dale, krds, mdn, react, tds, topic} from './sources';

export const textInput = topic('TextInput', /\b(?:text[- ]?(?:field|input)|input)\b|텍스트\s*필드|입력\s*(?:란|필드|창)|한\s?줄\s*입력|플레이스홀더|\bplaceholder\b/i,
  dale('TextInput','이름·이메일·검색어처럼 사용자가 직접 입력할 내용을 예로 듭니다.'),
  krds('텍스트 입력 필드','09_03','한 줄 입력에 레이블을 제공합니다. 입력하면 사라지는 플레이스홀더는 레이블이나 도움말을 대신하지 않습니다.'),
  tds('TextField','오류 상태를 표시하는 예와 도움말로 수정 방법까지 설명하는 예를 비교합니다.','TextField/text-field'));

export const passwordInput = topic('PasswordInput', /\bpassword(?:[- ]?input)?\b|비밀\s*번호|패스워드/i,
  dale('PasswordInput','인증에 쓰는 비밀번호 입력 예에서 레이블과 입력 예시를 구분합니다.'));

export const fields = [textInput,passwordInput,
  topic('TextArea', /\btext[- ]?area\b|텍스트\s*영역|여러\s?줄|멀티라인/i,
    krds('텍스트 영역','09_02','여러 줄의 입력 목적은 레이블로, 글자 수 제한과 남은 입력 가능 분량은 별도 정보로 설명합니다.'),
    tds('TextArea','여러 줄 입력에서 높이를 고정하는 경우와 내용에 따라 늘리는 경우를 비교합니다.','TextField/text-area'),
    react('textarea','제어하는 텍스트는 value와 onChange로, 제어하지 않는 입력의 초깃값은 defaultValue로 설명합니다.')),
  topic('Label', /\blabel\b|레이블|라벨|htmlFor/i,
    dale('Label','입력 요소에 이름을 붙여 필드의 목적을 설명합니다.')),
];

export const inputState = topic('입력 상태', /\b(?:(?:default)?(?:checked|value)|on(?:checked)?change|uncontrolled|controlled)\b|제어|초깃값|(?:초기|현재)\s?(?:값|상태)|체크\s*여부/i,
  react('input','checked는 체크박스·라디오의 선택 여부입니다. 제출 값과 구분합니다. defaultChecked·defaultValue는 제어하지 않는 입력의 초깃값입니다.'));

export const accessibility = topic('접근성', /접근성|접근\s*가능한\s*이름|스크린\s*리더|화면\s*낭독|보조\s*기술|키보드|방향키|스페이스\s*바|초점|포커스|\b(?:a11y|aria|keyboard|focus|tabindex|screen\s?reader|space|enter|escape)\b/i,
  dale('접근성','역할과 접근 가능한 이름, 키보드 정지점과 초점 표시를 구분합니다. 비밀번호 표시 버튼의 aria-pressed는 특정 사용 예입니다.','a11y-guide'));

export const shared = [inputState,accessibility,
  topic('접근 가능한 이름', /aria-label(?:ledby)?|접근\s*가능한\s*이름|대체\s*텍스트|아이콘\s*버튼|icon[- ]?button/i,
    mdn('aria-label','Accessibility/ARIA/Reference/Attributes/aria-label','눈에 보이는 텍스트를 참조할 수 있는지 먼저 확인합니다. 아이콘만 있는 버튼에 이름을 제공하는 예를 보여 줍니다.')),
  topic('비활성', /비활성|사용\s*불가|\bdisabled\b/i,
    mdn('disabled','HTML/Reference/Attributes/disabled','HTML에서 disabled는 컨트롤과 상호작용할 수 없는 상태입니다. 꺼짐이나 선택 해제를 뜻하지 않습니다.')),
  topic('읽기 전용', /읽기\s*전용|\bread[- ]?only\b/i,
    mdn('readonly','HTML/Reference/Attributes/readonly','readonly는 사용자가 값을 편집할 수 없다는 뜻입니다.')),
  topic('오류', /오류|에러|유효성|검증\s*실패|\b(?:invalid|error|validation|errorMessage)\b/i,
    krds('오류','07','사전 경고와 이미 발생한 오류를 구분하고, 어느 지점에서 무엇을 고쳐야 작업을 계속할 수 있는지 설명합니다.')),
  topic('Form', /\b(?:form|submit|required|helperText)\b|입력\s*폼|입력\s*양식|제출|필수|도움말|폼\s*검증/i,
    krds('입력폼','08','필수·선택 입력 항목을 구분합니다. 각 필드에 접근 가능한 이름을 제공하고 오류가 난 항목을 알립니다.'),
    dale('폼 패턴','입력 전에 필요한 형식 안내와 입력 후에 알 수 있는 오류 메시지를 구분합니다.','form-patterns')),
];
