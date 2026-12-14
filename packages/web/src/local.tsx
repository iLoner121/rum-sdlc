import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { LocalProvider } from '@rumsdlc/sdk/local'
import { DevicePage, DeviceSession, type DeviceState } from './device.js'
import './styles.css'

function Local() {
  const [state, update] = useState<DeviceState>({rows: [], loading: true, online: false})
  const [session] = useState(() => new DeviceSession(new LocalProvider(), update))
  useEffect(() => { void session.refresh(false) }, [session])
  return <DevicePage session={session} state={state}/>
}

render(<Local/>, document.getElementById('app')!)
