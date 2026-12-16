import {apg, dale, krds, react, tds, topic} from './sources';

export const toggle = topic('Toggle', /\btoggle(?:[- ]?button|group)?\b|토글(?!\s*스위치)|\b(?:default)?pressed\b|onPressedChange|눌림|눌린 상태/i,
  apg('Button','button','토글 버튼의 눌림·해제는 aria-pressed로 표현합니다. 상태를 바꿔도 레이블을 유지하는 방식과 동작 이름을 바꾸는 방식을 구분합니다.'));

export const switchControl = topic('Switch', /\bswitch\b|스위치|켜짐|꺼짐|켜기|끄기|켜고\s*끄|\bon\s*[/·]\s*off\b/i,
  krds('토글 스위치','06_07','설정을 켜고 끄는 즉시 결과가 반영되는 경우와 제출이 필요한 선택을 구분합니다. 레이블은 유지하고 상태를 따로 표시합니다.'),
  tds('Switch','켜짐·꺼짐(checked)과 조작 불가(disabled)는 별개입니다. 스크린 리더에 전달하는 상태와 설정의 이름도 구분합니다.'),
  apg('Switch','switch','Space로 상태를 전환합니다. switch 역할의 aria-checked와 네이티브 체크박스의 checked를 구분합니다.'));

export const checkbox = topic('Checkbox', /\bcheck[- ]?box(?:[- ]?group)?\b|체크\s?박스|다중\s*선택|복수\s*선택|전체\s*선택|부분\s*선택|중간\s*상태|\b(?:indeterminate|mixed)\b/i,
  dale('Checkbox','개별 항목의 선택(Checked)과 해제(Unchecked)를 구분합니다.'),
  krds('체크박스','06_02','각 항목을 독립적으로 선택·해제합니다. 전체 선택 항목에는 일부만 선택한 중간 상태도 표시합니다.'),
  tds('Checkbox','checked로 외부에서 선택을 관리하는 경우와 defaultChecked로 처음 선택 여부만 정하는 경우를 비교합니다.'),
  apg('Checkbox','checkbox','초점을 받은 체크박스에서 Space로 상태를 바꿉니다. aria-checked의 mixed는 일부 선택 상태입니다.'));

export const checkboxGroup = topic('CheckboxGroup', /\bcheck[- ]?box[- ]?group\b|체크\s?박스\s*(?:그룹|묶음)/i,
  dale('CheckboxGroup','여러 항목을 한 질문으로 묶습니다. 그룹 레이블·도움말과 개별 항목의 이름을 구분합니다.'));

export const radio = topic('RadioGroup', /\bradio(?:[- ]?(?:button|group))?\b|라디오|단일\s*선택|하나만\s*선택/i,
  dale('RadioGroup','한 그룹에서 하나만 선택합니다. 옵션을 한눈에 보여 줄 때와 목록을 펼쳐 고를 때를 비교합니다.'),
  krds('라디오 버튼','06_01','같은 그룹에서 다른 항목을 선택하면 이전 선택이 해제됩니다. 체크박스처럼 항목마다 독립적으로 해제하는 방식과 다릅니다.'),
  apg('Radio Group','radio','일반 그룹은 방향키로 초점과 선택을 함께 옮깁니다. 도구 모음 안에서는 초점만 옮길 수 있어 구분합니다.'));

export const select = topic('Select', /\b(?:select|dropdown|listbox)\b|셀렉트|드롭\s?다운|선택\s*목록/i,
  dale('Select','공간이 좁거나 모든 선택지를 한눈에 볼 필요가 없을 때 목록에서 한 항목을 고르는 예입니다.'),
  krds('셀렉트','06_03','목록의 펼침·접힘, 키보드 초점이 있는 항목, 이미 선택한 값을 구분합니다.'),
  react('select','내장 select에서 현재 선택은 value, 초기 선택은 defaultValue로 설명합니다. multiple일 때의 배열은 별도 사례입니다.'));

export const selection = [toggle,switchControl,checkboxGroup,checkbox,radio,select];
