import {dale, topic} from './sources';

export const layout = [
  topic('Box', /(?<!check[- ])\bbox\b|(?<!체크\s*)박스/i,
    dale('Box','같은 모양의 상자라도 선택한 HTML 태그에 따라 문서 구조와 랜드마크가 달라집니다.')),
  topic('Divider', /\bdivider\b|구분선|디바이더/i,
    dale('Divider','정보 묶음의 경계를 시각적으로 구분합니다.')),
  topic('Flex', /\bflex\b|플렉스/i,
    dale('Flex','방향을 뒤집어 배치할 때 화면 순서와 키보드·스크린 리더가 따르는 DOM 순서를 구분합니다.')),
  topic('Grid', /\bgrid\b|그리드/i,
    dale('Grid','고정 폭과 남는 폭의 비율로 열을 배치하는 경우를 비교합니다.')),
  topic('HStack', /\bh[- ]?stack\b|가로\s*스택/i,
    dale('HStack','자식을 가로 한 줄로 배치합니다. 방향을 바꿔야 하는 경우와 구분합니다.')),
  topic('VStack', /\bv[- ]?stack\b|세로\s*스택/i,
    dale('VStack','자식을 세로 한 열로 배치하며, 폭을 채우는 경우의 정렬을 따로 설명합니다.')),
  topic('Heading', /\bheading\b|헤딩|제목\s*수준/i,
    dale('Heading','페이지 제목이나 섹션 구조를 나타냅니다. 예제에서 제목 수준과 크기를 구분합니다.')),
  topic('Text', /\btext\b(?![- ]?(?:area|input|field)\b)|본문\s*텍스트/i,
    dale('Text','본문의 크기·굵기 같은 표현과 p·span·strong 같은 태그의 의미를 구분합니다.')),
];
