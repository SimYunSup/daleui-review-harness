import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Switch} from './src/components/Switch/Switch';

const root = document.querySelector<HTMLDivElement>('#root')!;
const controlled = root.dataset.mode === 'hold';
const initial = root.dataset.initial === 'true';

function App() {
  const [parent, setParent] = useState(initial);
  const [requests, setRequests] = useState<boolean[]>([]);
  const [resets, setResets] = useState(0);
  return <form onReset={() => setResets(count => count + 1)}>
    <Switch label="알림 받기" name="notifications"
      {...(controlled ? {checked: parent} : {defaultChecked: initial})}
      onChange={next => setRequests(values => [...values, next])}/>
    {controlled && <button type="button" disabled={!requests.length}
      onClick={() => setParent(requests[requests.length - 1])}>요청 반영</button>}
    <button type="reset">초기화</button>
    <output>{JSON.stringify({parent: controlled ? parent : null, requests, resets})}</output>
  </form>;
}

createRoot(root).render(<App/>);
