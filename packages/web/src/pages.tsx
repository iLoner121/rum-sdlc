import { render } from 'preact'
import { protocolVersion } from '@rumsdlc/sdk'

render(<h1>RumSDLC · {protocolVersion}</h1>, document.body)
