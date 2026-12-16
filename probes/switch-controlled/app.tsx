import React, {useId, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Switch} from '@ark-ui/react/switch';
import {normalizeProps, useMachine} from '@zag-js/react';
import * as zag from '@zag-js/switch';

interface Props {
  name: string;
  checked: boolean;
  onCheckedChange(details: {checked: boolean}): void;
}

function ZagSwitch(props: Props) {
  const service = useMachine(zag.machine, {...props, id: useId()});
  const api = zag.connect(service, normalizeProps);
  return <label {...api.getRootProps()}>
    <span {...api.getControlProps()}><span {...api.getThumbProps()}/></span>
    <span {...api.getLabelProps()}>Notifications</span>
    <input {...api.getHiddenInputProps()}/>
  </label>;
}

const root = document.querySelector<HTMLDivElement>('#root')!;
function App() {
  const [checked, setChecked] = useState(root.dataset.initial === 'on');
  const [requests, setRequests] = useState<boolean[]>([]);
  const props: Props = {name: 'notifications', checked, onCheckedChange({checked: next}) {
    setRequests(values => [...values, next]);
    if (root.dataset.action === 'accept') setChecked(next);
  }};
  return <form>
    <output id="parent">{String(checked)}</output>
    <output id="requests">{JSON.stringify(requests)}</output>
    {root.dataset.component === 'native' ?
      <label><input type="checkbox" name={props.name} checked={checked} onChange={event => props.onCheckedChange(event.currentTarget)}/> Notifications</label> :
      root.dataset.component === 'zag' ? <ZagSwitch {...props}/> :
      <Switch.Root {...props}>
        <Switch.Control><Switch.Thumb/></Switch.Control>
        <Switch.Label>Notifications</Switch.Label>
        <Switch.HiddenInput/>
      </Switch.Root>}
  </form>;
}

createRoot(root).render(<App/>);
