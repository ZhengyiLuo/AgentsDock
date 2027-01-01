import assert from 'node:assert/strict'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { create } from 'zustand'
import { build } from 'esbuild'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.requestAnimationFrame ??= callback => setTimeout(() => callback(Date.now()), 0)
globalThis.cancelAnimationFrame ??= clearTimeout
const store = create(() => ({}))
const fixture = { store, nativeClears: 0, nativeFocuses: 0, nativeBlurs: 0, keyboardDismisses: 0, alerts: [], reads: [], sends: [], routeReads: [], revokes: [], skips: [], width: 390, scheme: 'dark', client: { isValidated: true, validationRevision: 1 } }
globalThis.__teamComposerFixture = fixture
const mocks = {
  '@react-native-async-storage/async-storage': `const prefs = new Map(); export default {getItem: async k => prefs.get(k),setItem: async (k,v) => prefs.set(k,v)}`,
  '../api/voice-call': `export function startVoiceCall(_client, chat, profile, current, update, _load, timing) {
    const f = globalThis.__teamComposerFixture
    f.callProfile = profile; f.timing = timing
    f.callEnds = 0; f.owner = chat; f.callCurrent = current; f.callUpdate = update; f.callMutes = []
    update({ state: 'connected' })
    return { end() { f.callEnds++ }, mute(muted) { f.callMutes.push(muted) } }
  }`,
  'expo-modules-core': `export const requireOptionalNativeModule = () => ({
    addListener(_, handle) { const f = globalThis.__teamComposerFixture; f.speech = handle; return { remove() { f.speech = null } } },
    async start(id) { globalThis.__teamComposerFixture.mic = id },
    async cancel(id) { globalThis.__teamComposerFixture.cancelled = id },
    async stop(id) { globalThis.__teamComposerFixture.stopped = id },
  })`,
  './file-viewer/FileViewerContext': `export const useFileViewer=()=>({openArtifacts:request=>globalThis.__teamComposerFixture.opened=request});`,
  'react-native': `import { createElement } from 'react'; const fixture=globalThis.__teamComposerFixture;
    export const PermissionsAndroid={}, AppState={addEventListener(_, cb){ fixture.appState = cb; return {remove(){fixture.appState=null}} }};
    export const View='View', Text='Text', ScrollView='ScrollView', ActivityIndicator='ActivityIndicator';
    export const Pressable = props => createElement('Pressable', props, typeof props.children === 'function' ? props.children({pressed:false}) : props.children);
    export const Modal = ({visible=true,...props}) => visible ? createElement('Modal',props) : null;
    export const FlatList = ({data=[],renderItem,ListEmptyComponent,ListHeaderComponent,ListFooterComponent,...props}) => createElement('FlatList',props,ListHeaderComponent,data.length ? data.map((item,index) => createElement('ListItem',{key:item.id||index},renderItem({item,index}))) : typeof ListEmptyComponent === 'function' ? createElement(ListEmptyComponent) : ListEmptyComponent, ListFooterComponent);
    export const StyleSheet={create:value=>value,hairlineWidth:0.5,absoluteFill:{},flatten:value=>Object.assign({},...[value].flat(Infinity).filter(Boolean))};
    export const Platform={OS:'ios',select:choices=>choices.ios??choices.default};
    export const useColorScheme=()=>fixture.scheme; export const useWindowDimensions=()=>({width:fixture.width,height:844,scale:3,fontScale:1});
    export const Alert={alert:(...args)=>fixture.alerts.push(args)}; export const ActionSheetIOS={showActionSheetWithOptions:(options,callback)=>fixture.actionSheet={options,callback}};`,
  'react-native-safe-area-context': `export const SafeAreaView='SafeAreaView'; export const useSafeAreaInsets=()=>({top:0,bottom:0,left:0,right:0});`,
  'expo-image': `export const Image='Image';`,
  '../../modules/agentsdock-layout-geometry/src': `export const ChatKeyboardShortcuts='ChatKeyboardShortcuts';`,
  './ComposerImagePaste': `import {createElement} from 'react'; export const ComposerImagePaste=props=>createElement('ComposerImagePaste',props,props.children); export const readClipboardImages=()=>globalThis.__teamComposerFixture.readClipboard();`,
  'expo-document-picker': `export async function getDocumentAsync(){return {canceled:true}}`,
  'expo-image-picker': `export async function requestMediaLibraryPermissionsAsync(){return {granted:true}} export async function launchImageLibraryAsync(){return {canceled:true}}`,
  '@expo/ui/community/menu': `export const MenuView='MenuView';`,
  'lucide-react-native': `export const Mic='Mic', MicOff='MicOff', Phone='Phone', PhoneOff='PhoneOff', AlertCircle='AlertCircle', ArrowDown='ArrowDown', ArrowUp='ArrowUp', Check='Check', ChevronDown='ChevronDown', ChevronLeft='ChevronLeft', Layers='Layers', ChevronRight='ChevronRight', CornerDownRight='CornerDownRight', ListOrdered='ListOrdered', File='File', Mail='Mail', MoreHorizontal='MoreHorizontal', MessageCircleMore='MessageCircleMore', MessageSquareShare='MessageSquareShare', MessageSquareText='MessageSquareText', Paperclip='Paperclip', Search='Search', Send='Send', Square='Square', Trash2='Trash2', Video='Video', X='X', Server='Server', RefreshCw='RefreshCw';`,
  '../store/useAppStore': `export const useAppStore=globalThis.__teamComposerFixture.store; export const client=globalThis.__teamComposerFixture.client;`,
  './store/useAppearanceStore': `export const useAppearanceStore=selector=>selector({preference:'system'});`,
  '../lib/analytics': `export function trackEvent(){}`,
  '../lib/app-keyboard': `export async function dismissAppKeyboard(){globalThis.__teamComposerFixture.keyboardDismisses++}`,
  './AppText': `import {forwardRef,createElement} from 'react'; export const Text='Text'; export const TextInput=forwardRef((props,ref)=>createElement('TextInput',{...props,ref}));`,
  './BackendMark': `export const BackendMark='BackendMark';`,
  './CodexPermissionMenu': `export const CodexPermissionMenu=()=>null;`,
  './ClaudePermissionMenu': `export const ClaudePermissionMenu=()=>null;`,
  './CursorPermissionMenu': `export const CursorPermissionMenu=()=>null;`,
  './OptionalAgentPermissionMenu': `export const OptionalAgentPermissionMenu=()=>null;`,
  './CodexGoalBar': `export const CodexGoalBar=()=>null;`,
  './CodexRuntimeContext': `export const useCodexRuntime=()=>({refresh:async()=>{}});`,
  './ClaudeRuntimeContext': `export const useClaudeRuntime=()=>({refresh:async()=>{}});`,
  './FullscreenImageViewer': `export const SwipeDismissImage='SwipeDismissImage';`,
  './FullscreenMediaStage': `export const FullscreenMediaStage='FullscreenMediaStage', mediaOrientations=['portrait'];`,
}
mocks['./useAppStore'] = mocks['../store/useAppStore']
const outfile = path.resolve('build/tmp', `team-composer-tests-${process.pid}.mjs`)
await mkdir(path.dirname(outfile), { recursive: true })
await build({
  stdin: { contents: `export { Composer, ChatTargetPicker, QueueShelf } from './src/components/Composer'; export { TeamTargetPicker } from './src/components/TeamTargetPicker'; export { LiveVoiceBar } from './src/components/LiveVoiceCall'; export { returnToVoiceChat } from './src/store/liveVoiceCall';`, resolveDir: process.cwd(), loader: 'ts' },
  outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external', jsx: 'automatic', logLevel: 'silent', loader: { '.png': 'dataurl' },
  plugins: [{ name: 'team-composer-native-hosts', setup(context) {
    context.onResolve({ filter: /.*/ }, args => args.path === 'react' ? { path: args.path, external: true }
      : mocks[args.path] ? { path: args.path, namespace: 'team-composer-mock' } : undefined)
    context.onLoad({ filter: /.*/, namespace: 'team-composer-mock' }, args => ({ contents: mocks[args.path], loader: 'js' }))
  } }],
})
after(async () => { await unlink(outfile); delete globalThis.__teamComposerFixture })
const { Composer, ChatTargetPicker, QueueShelf, TeamTargetPicker, LiveVoiceBar, returnToVoiceChat } = await import(pathToFileURL(outfile).href)

function health() { return { ok: true, server_identity: 'local-server', server_instance_id: 'instance', capabilities: {
  agent_team_messages_v1: { available: true, version: 1, mention_sigil: '@@', send_requires_mention: true },
  team_hub_v1: { available: true, version: 1, server_session_base_path: '/api/team-hub-server', hub_id: 'hub' },
} } }
function reset(patch = {}) {
  fixture.nativeClears = 0
  fixture.nativeFocuses = 0; fixture.nativeBlurs = 0; fixture.keyboardDismisses = 0
  fixture.alerts.length=0; fixture.reads.length=0; fixture.sends.length=0; fixture.client.isValidated=true; fixture.client.validationRevision=1
  fixture.client.voiceLifetimeSignal = new AbortController().signal
  fixture.routeReads.length=0;fixture.revokes.length=0;fixture.skips.length=0;fixture.width=390;fixture.scheme='dark'
  fixture.client.teamNetworkGet = async (base, endpoint) => {
    fixture.reads.push([base,endpoint])
    if (endpoint === '/v1/health') return {hub_id:'hub',capabilities:{team_messages_v1:{available:true,version:1}}}
    if (endpoint === '/v1/server-session') return {principal:{id:'local-node',kind:'node'},teams:[{id:'team',display_name:'My team',status:'active'}]}
    if (endpoint.startsWith('/v1/teams/team/network')) return {network:{id:'team',hub_id:'hub'},servers:[{id:'remote-node',server_identity:'remote-server',display_name:'Mac Studio',recipient_display_name:'Mac Studio',owned_by_caller:false,status:'active'}],has_more:false}
    throw new Error(`Unexpected team endpoint: ${endpoint}`)
  }
  store.setState({
    activeProfileId:'profile',profileGeneration:1,selectedSessionId:'chat',connected:true,connecting:false,switchingProfileId:null,workspaceAdopting:false,
    health:health(),sessions:[{id:'chat',title:'Mobile',backend:'codex'}],snapshots:{},runtime:null,profiles:[],
    drafts:{chat:''},uploads:{},uploadPending:{},uploadFailed:{},queuedRunStatus:{},chatReferencesBySession:{},teamReferencesBySession:{},
    activeSessionIds:new Set(),sendingSessionIds:new Set(),stoppingSessionIds:new Set(),turnAdmissionTokens:{},
    agentRoutesBySession:{},agentRouteErrorsBySession:{},agentRouteLoadingSessionIds:new Set(),revokingAgentRouteIds:new Set(),skippingQueuedDeliveryIds:new Set(),pendingQueuedRunIds:new Set(),
    runtimeCatalogLoading:false,runtimeCatalogError:null,refreshSessionModels:async()=>true,
    refreshAgentRoutes:async(...args)=>{fixture.routeReads.push(args);return store.getState().agentRoutesBySession[args[0]]??null},
    revokeAgentRoute:async(...args)=>{fixture.revokes.push(args);return true},
    skipQueuedDelivery:async(...args)=>{fixture.skips.push(args);return true},
    setSessionDraft:(id,text)=>store.setState(state=>({drafts:{...state.drafts,[id]:text}})),
    setChatReferencesForSession:(id,references)=>store.setState(state=>({chatReferencesBySession:{...state.chatReferencesBySession,[id]:references}})),
    setTeamReferencesForSession:(id,references)=>store.setState(state=>({teamReferencesBySession:{...state.teamReferencesBySession,[id]:references}})),
    beginTurnAdmission:id=>{if(store.getState().turnAdmissionTokens[id])return null;store.setState(state=>({turnAdmissionTokens:{...state.turnAdmissionTokens,[id]:'admitted'}}));return 'admitted'},
    endTurnAdmission:id=>store.setState(state=>({turnAdmissionTokens:{...state.turnAdmissionTokens,[id]:undefined}})),
    sendPrompt:async(...args)=>{fixture.sends.push(args);return true},
    ...patch,
  },true)
}
async function render(props={}) {
  let renderer
  await act(async()=>{renderer=TestRenderer.create(React.createElement(Composer,{sessionId:'chat',keyboardVisible:true,onSent(){},onOpenMcp(){},...props}),{createNodeMock:()=>({focus(){fixture.nativeFocuses++},blur(){fixture.nativeBlurs++},clear(){fixture.nativeClears++},setSelection(){},setNativeProps(){}})})})
  return renderer
}
const byID=(renderer,id)=>renderer.root.findAll(node=>typeof node.type==='string'&&node.props.testID===id)
const texts=renderer=>renderer.root.findAllByType('Text').map(node=>node.children.filter(child=>typeof child==='string').join('')).join('\n')
const type=async(renderer,value)=>act(async()=>byID(renderer,'chat-composer-input')[0].props.onChangeText(value))

test('new-chat agent choices carry logos and explicit API routing after dismissal', async () => {
  const updates = []
  reset({
    health: { ...health(), capabilities: { ...health().capabilities, codex_provider_v1: { per_chat: true, per_chat_models: true } } },
    runtime: { backends: { codex: { native_credentials_present: true, custom_provider: { configured: true, available: true } } } },
    updateSession: async (...args) => { updates.push(args); return true },
  })
  const renderer = await render()
  try {
    await act(async () => byID(renderer, 'chat-runtime-menu')[0].props.onPress())
    await act(async () => byID(renderer, 'agent-picker-agents')[0].props.onPress())
    const row = byID(renderer, 'agent-choice-codex-custom')[0]
    assert.equal(row.findByType('BackendMark').props.backend, 'codex')
    assert.equal(byID(renderer, 'agent-choice-codex')[0].props.accessibilityLabel, 'Codex')
    const dismissed = renderer.root.findByType('Modal').props.onDismiss
    await act(async () => row.props.onPress())
    assert.deepEqual(updates, [])
    await act(async () => dismissed())
    assert.deepEqual(updates, [['chat', { backend: 'codex', codex_provider: 'custom', provider_connection: 'default', model: null, effort: null }, 1]])
  } finally { await act(async () => renderer.unmount()) }
})

test('agent selection rejects an old server scope and started chats expose no switch choices', async () => {
  const updates = []
  reset({ updateSession: async (...args) => { updates.push(args); return true } })
  const renderer = await render()
  try {
    await act(async () => byID(renderer, 'chat-runtime-menu')[0].props.onPress())
    await act(async () => byID(renderer, 'agent-picker-agents')[0].props.onPress())
    const dismissed = renderer.root.findByType('Modal').props.onDismiss
    await act(async () => byID(renderer, 'agent-choice-claude')[0].props.onPress())
    await act(async () => store.setState({ profileGeneration: 2 }))
    await act(async () => dismissed())
    assert.deepEqual(updates, [])
    await act(async () => store.setState({ sessions: [{ id: 'chat', backend: 'codex', title: 'Started', backend_locked: true }] }))
    await act(async () => byID(renderer, 'chat-runtime-menu')[0].props.onPress())
    assert.equal(byID(renderer, 'agent-picker-agents').length, 0)
    assert.equal(byID(renderer, 'agent-choice-claude').length, 0)
    assert.equal(byID(renderer, 'agent-choice-codex').length, 0)
    assert.equal(byID(renderer, 'agent-reload').length, 1)
  } finally { await act(async () => renderer.unmount()) }
})

test('folded active Codex thread lists scoped models, adjusts effort and keeps model and endpoint changes separate', async () => {
  const updates = []
  const codexHealth = { ...health(), capabilities: { ...health().capabilities, codex_provider_v1: { available: true, per_chat: true, per_chat_models: true } } }
  reset({
    health: codexHealth,
    activeSessionIds: new Set(['chat']),
    sessions: [{ id: 'chat', backend: 'codex', codex_thread_id: 'thread', model: 'old', effort: 'high' }],
    runtime: { backends: { codex: {
      native_credentials_present: true, available: true,
      models: [{ value: 'new', label: 'New', efforts: [{ value: 'low', label: 'Low' }] }, { value: 'denied', label: 'Denied', locked: true }],
      custom_provider: { configured: true, available: true, models: [{ value: 'foreign-model', label: 'Foreign model' }] },
    } } },
    updateSession: async (...args) => { updates.push(args); return true },
  })
  fixture.width = 466
  const renderer = await render()
  const press = id => act(async () => byID(renderer, id)[0].props.onPress())
  try {
    await press('chat-runtime-menu')
    assert.equal(byID(renderer, 'agent-picker-models')[0].props.accessibilityValue.text, 'old')
    assert.equal(byID(renderer, 'agent-model-choice-new').length, 0)
    assert.equal(byID(renderer, 'agent-reload').length, 0)
    await press('agent-picker-agents')
    assert.equal(byID(renderer, 'agent-choice-claude').length, 0)
    await press('agent-picker-back')
    await press('agent-picker-models')
    assert.ok(texts(renderer).includes('Current model: old'))
    assert.equal(byID(renderer, 'agent-model-choice-denied').length, 0)
    assert.equal(byID(renderer, 'agent-model-choice-foreign-model').length, 0)
    assert.equal(byID(renderer, 'agent-choice-claude').length, 0)
    assert.equal(byID(renderer, 'agent-reload').length, 0)
    const dismissed = renderer.root.findByType('Modal').props.onDismiss
    await press('agent-model-choice-new')
    assert.deepEqual(updates, [])
    await act(async () => dismissed())
    assert.deepEqual(updates, [['chat', { model: 'new', effort: 'low' }, 1]])
    await press('chat-runtime-menu')
    await press('agent-picker-agents')
    const dismissedEndpoint = renderer.root.findByType('Modal').props.onDismiss
    await press('agent-choice-codex-custom')
    await act(async () => dismissedEndpoint())
    assert.deepEqual(updates.at(-1), ['chat', { backend: 'codex', codex_provider: 'custom', provider_connection: 'default', model: null, effort: null }, 1])
  } finally { await act(async () => renderer.unmount()) }
})

test('running chat switches through model names, reconciles Ultra and ignores a delayed choice after a newer edit', async () => {
  const updates = []
  const session = { id: 'chat', backend: 'codex', codex_thread_id: 'thread', model: 'six', effort: 'ultra' }
  const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(value => ({ value, label: value }))
  const longName = 'A long model display name with the version at the end'
  reset({
    sessions: [session], activeSessionIds: new Set(['chat']),
    runtime: { backends: { codex: {
      available: true, default_model: 'four',
      models: [{ value: 'six', label: longName }, { value: 'four', label: 'Four' }],
      model_efforts: { six: levels, four: levels.slice(0, 4) },
    } } },
    updateSession: async (...args) => {
      updates.push(args)
      store.setState({ sessions: [{ ...session, ...args[1] }] })
      return true
    },
  })
  const renderer = await render()
  const press = id => act(async () => byID(renderer, id)[0].props.onPress())
  const modal = () => renderer.root.findByType('Modal').props
  try {
    await press('chat-runtime-menu')
    assert.equal(byID(renderer, 'agent-picker-models')[0].props.accessibilityValue.text, longName)
    for (const {value} of levels) assert.equal(byID(renderer, 'agent-effort-choice-' + value)[0].props.accessibilityState.selected, value === 'ultra')
    await press('agent-picker-models')
    assert.equal(byID(renderer, 'agent-model-choice-six')[0].props.accessibilityState.selected, true)
    assert.equal(byID(renderer, 'agent-model-choice-default')[0].props.accessibilityLabel, 'Server default (Four)')
    await act(async () => modal().onRequestClose())
    assert.equal(byID(renderer, 'agent-model-choice-four').length, 0)
    await press('agent-picker-models')
    const close = modal().onDismiss
    await press('agent-picker-close')
    await act(async () => close())
    assert.deepEqual(updates, [])
    await press('chat-runtime-menu')
    await press('agent-picker-models')
    const change = modal().onDismiss
    await press('agent-model-choice-four')
    await act(async () => change())
    assert.deepEqual(updates, [['chat', { model: 'four', effort: 'xhigh' }, 1]])
    await press('chat-runtime-menu')
    assert.equal(byID(renderer, 'agent-effort-choice-ultra').length, 0)
    assert.equal(byID(renderer, 'agent-effort-choice-xhigh')[0].props.accessibilityState.selected, true)
    await press('agent-picker-models')
    const stale = modal().onDismiss
    await press('agent-model-choice-six')
    await act(async () => store.setState({ sessions: [{ ...session, model: 'four', effort: 'low' }] }))
    await act(async () => stale())
    assert.equal(updates.length, 1)
  } finally { await act(async () => renderer.unmount()) }
})

test('active chat picker changes effort in place, follows the model and resets to the server default', async () => {
  const updates = []
  const session = { id: 'chat', backend: 'codex', codex_thread_id: 'thread', model: 'current', effort: 'medium' }
  const levels = [{ value: 'medium', label: 'Medium' }, { value: 'ultra', label: 'Ultra' }, { value: 'locked', label: 'Locked', locked: true }]
  reset({
    sessions: [session], activeSessionIds: new Set(['chat']),
    runtime: { backends: { codex: {
      available: true, models: [{ value: 'current', label: 'Current' }, { value: 'other', label: 'Other' }],
      default_effort: 'medium', efforts: [{ value: 'low', label: 'Low' }], model_efforts: { current: levels, other: levels },
    } } },
    updateSession: async (...args) => {
      updates.push(args)
      store.setState({ sessions: [{ ...session, ...args[1] }] })
      return true
    },
  })
  const renderer = await render()
  const press = id => act(async () => byID(renderer, id)[0].props.onPress())
  const select = async value => {
    const { onDismiss } = renderer.root.findByType('Modal').props
    await press('agent-effort-choice-' + value)
    await act(async () => onDismiss())
  }
  try {
    await press('chat-runtime-menu')
    assert.ok(texts(renderer).includes('Reasoning effort'))
    assert.equal(byID(renderer, 'agent-effort-choice-medium')[0].props.accessibilityState.selected, true)
    assert.equal(byID(renderer, 'agent-effort-choice-default')[0].props.accessibilityLabel, 'Server default (medium)')
    assert.equal(byID(renderer, 'agent-effort-choice-low').length, 0)
    assert.equal(byID(renderer, 'agent-effort-choice-locked').length, 0)
    await select('ultra')
    assert.deepEqual(updates, [['chat', { effort: 'ultra' }, 1]])
    await press('chat-runtime-menu')
    assert.equal(byID(renderer, 'agent-effort-choice-ultra')[0].props.accessibilityState.selected, true)
    await select('default')
    assert.deepEqual(updates.at(-1), ['chat', { effort: null }, 1])
    await press('chat-runtime-menu')
    assert.equal(byID(renderer, 'agent-effort-choice-default')[0].props.accessibilityState.selected, true)
    const { onDismiss } = renderer.root.findByType('Modal').props
    await press('agent-effort-choice-ultra')
    await act(async () => store.setState({ sessions: [{ ...session, model: 'other', effort: null }] }))
    await act(async () => onDismiss())
    assert.equal(updates.length, 2, 'a delayed selection must not override a newer model')
  } finally { await act(async () => renderer.unmount()) }
})

test('missing bound models retry in place and stale modal callbacks cannot patch a different chat', async () => {
  const loads = [], updates = []
  const session = {
    id: 'chat', backend: 'codex', codex_thread_id: 'thread', model: 'native-model',
    codex_provider_control: { pending: true, requested_provider: 'custom', requested_model: 'saved-model',
      requested_catalog: { configured: true, available: true, default_model: 'saved-model' } },
  }
  reset({
    sessions: [session],
    runtime: { backends: { codex: { efforts: [{ value: 'native', label: 'Native effort' }], models: [{ value: 'native-model', label: 'Native' }], custom_provider: {
      configured: true, available: true, models: [{ value: 'other-endpoint', label: 'Other endpoint' }],
    } } } },
    refreshSessionModels: async (...args) => { loads.push(args); return false },
    updateSession: async (...args) => { updates.push(args); return true },
  })
  const renderer = await render()
  const press = id => act(async () => byID(renderer, id)[0].props.onPress())
  try {
    await press('chat-runtime-menu')
    assert.deepEqual(loads, [['chat', 1, false]])
    assert.equal(byID(renderer, 'agent-model-choice-default').length, 0)
    assert.equal(byID(renderer, 'agent-model-choice-native-model').length, 0)
    assert.equal(byID(renderer, 'agent-effort-choice-native').length, 0)
    assert.equal(byID(renderer, 'agent-model-choice-other-endpoint').length, 0)
    assert.ok(texts(renderer).includes('No selectable models.'))
    await act(async () => store.setState({ runtimeCatalogError: 'The server timed out.' }))
    assert.ok(texts(renderer).includes('The server timed out.'))
    await press('agent-model-refresh')
    assert.deepEqual(loads, [['chat', 1, false], ['chat', 1, true]])
    const control = session.codex_provider_control
    await act(async () => store.setState({ runtimeCatalogError: null, sessions: [{ ...session, codex_provider_control: { ...control,
      requested_catalog: { ...control.requested_catalog, models: [{ value: 'bound-model', label: 'Bound model' }], model_efforts: { 'saved-model': [{ value: 'high', label: 'High' }] } },
    } }] }))
    assert.equal(byID(renderer, 'agent-effort-choice-high').length, 1)
    assert.equal(byID(renderer, 'agent-effort-choice-native').length, 0)
    await press('agent-picker-models')
    assert.equal(byID(renderer, 'agent-model-choice-native-model').length, 0)
    assert.equal(byID(renderer, 'agent-model-choice-other-endpoint').length, 0)
    const dismissed = renderer.root.findByType('Modal').props.onDismiss
    await press('agent-model-choice-bound-model')
    await act(async () => store.setState({ selectedSessionId: 'other-chat' }))
    await act(async () => dismissed())
    assert.deepEqual(updates, [])
  } finally { await act(async () => renderer.unmount()) }
})

test('composer native-host harness keeps ordinary draft typing local without team discovery',async()=>{
  reset()
  const renderer=await render()
  try{
    await type(renderer,'Ordinary message.')
    assert.equal(store.getState().drafts.chat,'Ordinary message.')
    assert.deepEqual(fixture.reads,[])
    assert.equal(renderer.root.findAllByType('Modal').length,0)
  }finally{await act(async()=>renderer.unmount())}
})

const sideChatHealth=()=>({...health(),capabilities:{...health().capabilities,side_questions:{available:true,version:2,native_context:true,sync:true,backends:['codex','claude']}}})
const flattenStyle=style=>Object.assign({},...[style].flat(Infinity).filter(Boolean))
for(const width of [320,390,834]){
  test(`Side chat stays labeled and pinned at ${width}pt while parent work and the draft remain untouched`,async()=>{
    reset({health:sideChatHealth(),drafts:{chat:'Keep this main draft'},activeSessionIds:new Set(['chat'])})
    fixture.width=width
    let opens=0
    const renderer=await render({onSideChat(){opens++}})
    try{
      const layouts=renderer.root.findAll(node=>node.type==='View'&&typeof node.props.onLayout==='function')
      assert.equal(layouts.length,1)
      await act(async()=>layouts[0].props.onLayout({nativeEvent:{layout:{width:width-20}}}))
      const actions=byID(renderer,'chat-composer-actions')[0]
      assert.equal(actions.props.horizontal,true)
      assert.equal(actions.props.keyboardShouldPersistTaps,'always')
      assert.equal(actions.props.keyboardDismissMode,'none')
      const pinned=byID(renderer,'chat-composer-send-actions')[0]
      assert.equal(flattenStyle(pinned.props.style).flexShrink,0)
      for(const id of ['chat-side-chat','chat-stop','chat-send-now','chat-send']){
        assert.equal(actions.findAll(node=>typeof node.type==='string'&&node.props.testID===id).length,0)
        assert.equal(pinned.findAll(node=>typeof node.type==='string'&&node.props.testID===id).length,1)
      }
      const side=byID(renderer,'chat-side-chat')[0]
      assert.equal(side.props.accessibilityLabel,'Open side chat')
      assert.ok(side.findAll(node=>typeof node.type==='string' && node.children.includes('Side chat')).length)
      const style=flattenStyle(side.props.style({pressed:false}))
      assert.equal(style.width,44);assert.equal(style.height,44)
      assert.notEqual(side.props.disabled,true)
      await act(async()=>side.props.onPress())
      assert.equal(opens,1)
      assert.equal(store.getState().drafts.chat,'Keep this main draft')
      assert.equal(byID(renderer,'chat-composer-input')[0].props.value,'Keep this main draft')
      assert.equal(fixture.nativeClears,0);assert.equal(fixture.nativeBlurs,0);assert.equal(fixture.nativeFocuses,0);assert.equal(fixture.keyboardDismisses,0)
      assert.deepEqual(fixture.sends,[])
      assert.equal(store.getState().activeSessionIds.has('chat'),true)
    }finally{await act(async()=>renderer.unmount())}
  })
}

test('labeled composer reflows around pinned actions as the draft and split width change', async () => {
  reset({ health: sideChatHealth(), activeSessionIds: new Set(['chat']) })
  const renderer = await render({ onSideChat() {} })
  try {
    const card = renderer.root.find(node => node.type === 'View' && typeof node.props.onLayout === 'function')
    const actions = () => byID(renderer, 'chat-composer-actions')[0]
    const resize = (target, width) => act(async () => target.props.onLayout({ nativeEvent: { layout: { width } } }))
    const contentStyle = () => flattenStyle(actions().props.contentContainerStyle)

    await resize(card, 622)
    await resize(actions(), 474)
    assert.equal(contentStyle().width, 474)
    assert.equal(byID(renderer, 'chat-send-now').length, 0)

    await act(async () => store.setState({ drafts: { chat: 'New instruction' } }))
    await resize(actions(), 418)
    assert.equal(contentStyle().width, 418)
    assert.equal(byID(renderer, 'chat-send-now').length, 1)
    assert.equal(byID(renderer, 'chat-stop').length, 1)

    await resize(card, 300)
    await resize(actions(), 118)
    assert.equal(contentStyle().width, undefined, 'phone actions retain their scrollable width')
  } finally {
    await act(async () => renderer.unmount())
  }
})

test('composer Side chat stays hidden without its supported capability, provider, or owner callback',async()=>{
  for(const [capability,backend,callback] of [[health(),'codex',true],[sideChatHealth(),'gemini',true],[sideChatHealth(),'codex',false]]){
    reset({health:capability,sessions:[{id:'chat',title:'Mobile',backend}]})
    const renderer=await render(callback?{onSideChat(){assert.fail('unsupported Side chat cannot open')}}:{})
    try{assert.equal(byID(renderer,'chat-side-chat').length,0)}finally{await act(async()=>renderer.unmount())}
  }
})

test('old Side chat callbacks reject departed chat/server scopes or lost capability',async()=>{
  reset({health:sideChatHealth()})
  let opens=0
  const renderer=await render({onSideChat(){opens++}})
  try{
    const press=byID(renderer,'chat-side-chat')[0].props.onPress
    for(const changedScope of [{activeProfileId:'other-profile'},{profileGeneration:2},{switchingProfileId:'other-profile'},{workspaceAdopting:true}]){
      await act(async()=>store.setState(changedScope))
      await act(async()=>press())
      assert.equal(opens,0)
      await act(async()=>store.setState({activeProfileId:'profile',profileGeneration:1,switchingProfileId:null,workspaceAdopting:false}))
    }
    await act(async()=>store.setState({selectedSessionId:'other-chat'}))
    await act(async()=>press())
    assert.equal(opens,0)
    await act(async()=>store.setState({selectedSessionId:'chat',health:health()}))
    assert.equal(byID(renderer,'chat-side-chat').length,0)
    await act(async()=>press())
    assert.equal(opens,0)
  }finally{await act(async()=>renderer.unmount())}
})

test('Quick messages still sends only its chosen phrase beside the independent Side chat action',async()=>{
  reset({health:sideChatHealth(),drafts:{chat:'Keep my unsent draft'}})
  let opens=0
  const renderer=await render({onSideChat(){opens++}})
  try{
    const menu=renderer.root.findAllByType('MenuView').find(node=>node.props.title==='Quick messages')
    assert.ok(menu)
    const action=menu.props.actions[0]
    await act(async()=>{menu.props.onPressAction({nativeEvent:{event:action.id}});await Promise.resolve()})
    assert.equal(fixture.sends.length,1)
    assert.equal(fixture.sends[0][0],false)
    assert.equal(fixture.sends[0][3].promptOverride,action.title)
    assert.equal(fixture.sends[0][3].consumeComposer,false)
    assert.equal(store.getState().drafts.chat,'Keep my unsent draft')
    assert.equal(opens,0)
    await act(async()=>byID(renderer,'chat-side-chat')[0].props.onPress())
    assert.equal(opens,1)
    assert.equal(fixture.sends.length,1)
    assert.equal(store.getState().drafts.chat,'Keep my unsent draft')
  }finally{await act(async()=>renderer.unmount())}
})

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
const click=async(renderer,id)=>act(async()=>byID(renderer,id)[0].props.onPress())

test('on legacy servers hardware Enter admits the latest multiline draft once through Queue', async () => {
  reset({ activeSessionIds: new Set(['chat']) })
  const renderer = await render({ keyboardVisible: false })
  try {
    const submit = () => renderer.root.findByType('ChatKeyboardShortcuts').props.onSubmit()
    await act(async () => submit())
    assert.equal(fixture.sends.length, 0)
    await type(renderer, 'First line\n')
    assert.equal(fixture.sends.length, 0)
    const draft = 'First line\nLast keystroke'
    await act(async () => {
      byID(renderer, 'chat-composer-input')[0].props.onChangeText(draft)
      submit()
      submit()
    })
    assert.equal(fixture.sends.length, 1)
    const [steer, , sessionId, options] = fixture.sends[0]
    assert.equal(steer, false)
    assert.equal(sessionId, 'chat')
    assert.equal(options.admittedDraft, draft)
    assert.equal(options.consumeComposer, true)
    await act(async () => store.setState({ uploadPending: { chat: [{ uri: 'pending.png' }] } }))
    await act(async () => submit())
    assert.equal(fixture.sends.length, 1)
    assert.equal(store.getState().drafts.chat, draft)
  } finally { await act(async () => renderer.unmount()) }
})

for (const [backend, capability, mode] of [
  ['codex', 'codex_turn_steer_v1', 'steer'],
  ['claude', 'claude_turn_followup_v1', 'followup'],
]) {
  test(`${backend} Send and Return use native follow-ups, with a separate explicit alternative`, async () => {
    const file = { id: 'file-1', filename: 'notes.pdf', content_type: 'application/pdf' }
    reset({ health: { capabilities: { [capability]: { available: true } } },
      sessions: [{ id: 'chat', title: 'Current chat', backend }], activeSessionIds: new Set(['chat']),
      uploads: { chat: [file] } })
    const renderer = await render({ keyboardVisible: false })
    try {
      const alternateID = backend === 'codex' ? 'chat-queue' : 'chat-send-now'
      assert.equal(byID(renderer, 'chat-send')[0].props.accessibilityLabel, backend === 'codex' ? 'Steer current turn' : 'Send message')
      assert.equal(byID(renderer, alternateID)[0].props.accessibilityLabel, backend === 'codex' ? 'Queue message' : 'Send now')
      assert.equal(byID(renderer, 'chat-composer-input')[0].props.placeholder, 'Send a follow-up…')
      await click(renderer, 'chat-send')
      await type(renderer, 'Use this report')
      await act(async () => renderer.root.findByType('ChatKeyboardShortcuts').props.onSubmit())
      await click(renderer, alternateID)
      assert.equal(fixture.sends[2][3].queueOnly, backend === 'codex')
      assert.deepEqual(fixture.sends.map(([promote, , id, options]) => [
        promote, id, options.deliveryMode, options.admittedDraft, options.admittedFiles,
      ]), [
        [false, 'chat', mode, '', [file]],
        [false, 'chat', mode, 'Use this report', [file]],
        [backend === 'claude', 'chat', undefined, 'Use this report', [file]],
      ])
      await act(async () => store.setState({ activeSessionIds: new Set(['other']) }))
      assert.equal(byID(renderer, alternateID).length, 0)
      await click(renderer, 'chat-send')
      assert.equal(fixture.sends.at(-1)[3].deliveryMode, undefined)
    } finally { await act(async () => renderer.unmount()) }
  })
}

test('previewing an uploaded PDF, text file or video leaves the unsent message in its original chat', async () => {
  const files = ['report.pdf', 'run.txt', 'clip.mp4'].map(filename => ({ id: filename, filename, session_id: 'chat' }))
  const uploads = [...files, { id: 'other', filename: 'other.pdf', session_id: 'other' }]
  reset({ drafts: { chat: 'Review this' }, uploads: { chat: uploads } })
  const renderer = await render()
  try {
    for (const file of files) {
      await click(renderer, 'attachment-preview-' + file.id)
      assert.deepEqual(fixture.opened, { sessionId: 'chat', files, initialId: file.id, ownerKey: 'draft:chat' })
    }
    assert.equal(byID(renderer, 'attachment-preview-other')[0].props.disabled, true)
    assert.equal(store.getState().drafts.chat, 'Review this')
    assert.deepEqual(store.getState().uploads.chat, uploads)
    assert.deepEqual(fixture.sends, [])
  } finally { await act(async () => renderer.unmount()) }
})

for (const newerDraft of [false, true]) {
  test(`async send admission clears only its consumed native input (newer draft: ${newerDraft})`, async () => {
    const preflight = deferred(), response = deferred()
    reset({ sendPrompt: async () => {
      await preflight.promise
      store.setState(state => ({ sendingSessionIds: new Set(['chat']),
        drafts: state.drafts.chat === 'Submitted' ? { chat: '' } : state.drafts }))
      await response.promise
      return true
    } })
    const renderer = await render()
    let sending
    try {
      await type(renderer, 'Submitted')
      await act(async () => { sending = byID(renderer, 'chat-send')[0].props.onPress(); await Promise.resolve() })
      assert.equal(fixture.nativeClears, 0)
      if (newerDraft) await type(renderer, 'Keep newer typing')
      await act(async () => { preflight.resolve(); await Promise.resolve() })
      assert.equal(fixture.nativeClears, newerDraft ? 0 : 1)
      await type(renderer, 'Another draft')
      await act(async () => { response.resolve(); await sending })
      assert.equal(fixture.nativeClears, newerDraft ? 0 : 1, 'HTTP completion must not clear newer input')
      assert.equal(store.getState().drafts.chat, 'Another draft')
      await act(async () => { store.setState({ sendingSessionIds: new Set() }); store.setState({ sendingSessionIds: new Set(['chat']), drafts: { chat: '' } }) })
      assert.equal(fixture.nativeClears, newerDraft ? 0 : 1, 'finished observer is unsubscribed')
    } finally { preflight.resolve(); response.resolve(); await act(async () => renderer.unmount()) }
  })
}
const recipient=renderer=>renderer.root.findAllByType('Pressable').find(node=>node.props.accessibilityLabel==='Reference Mac Studio in My team')
async function renderPicker(overrides={}){
  let renderer
  const props={visible:true,width:390,query:'',sourceSessionId:'chat',referenceLimitReached:false,onQueryChange(){},onSelect(value){fixture.selected=value;return true},onClose(){},onDidDismiss(){},...overrides}
  await act(async()=>{renderer=TestRenderer.create(React.createElement(TeamTargetPicker,props))})
  return {renderer,props}
}

test('recipient picker uses approved proxy, displays destination and search, and accepts only one repeated tap',async()=>{
  reset();let selections=0
  const {renderer,props}=await renderPicker({onSelect(value){fixture.selected=value;selections++;return true}})
  try{
    assert.equal(fixture.reads.length,3)
    assert.ok(fixture.reads.every(([base])=>base==='/api/team-hub-server'))
    assert.match(texts(renderer),/Mac Studio/)
    assert.match(texts(renderer),/Server inbox/)
    assert.ok(recipient(renderer))
    await act(async()=>renderer.update(React.createElement(TeamTargetPicker,{...props,query:'not a server'})))
    assert.equal(recipient(renderer),undefined)
    assert.match(texts(renderer),/No matching/)
    assert.equal(fixture.reads.length,3,'Search is local, not a network request per keystroke')
    await act(async()=>renderer.update(React.createElement(TeamTargetPicker,props)))
    await act(async()=>{const select=recipient(renderer).props.onPress;select();select()})
    assert.equal(selections,1)
    assert.deepEqual(fixture.selected.target,{kind:'recipient',recipient_kind:'server',team_id:'team',target_id:'remote-node',display_name_snapshot:'Mac Studio'})
  }finally{await act(async()=>renderer.unmount())}
})

test('slow recipient discovery is visible and failed discovery has a working Retry',async()=>{
  reset()
  const initial=fixture.client.teamNetworkGet, pending=deferred()
  fixture.client.teamNetworkGet=(base,endpoint)=>endpoint==='/v1/health'?pending.promise:initial(base,endpoint)
  const {renderer}=await renderPicker()
  try{
    assert.equal(byID(renderer,'team-target-loading').length,1)
    assert.equal(recipient(renderer),undefined)
    await act(async()=>pending.reject(new Error('Network unavailable')))
    assert.equal(byID(renderer,'team-target-loading').length,0)
    assert.match(texts(renderer),/Network unavailable/)
    fixture.client.teamNetworkGet=initial
    await click(renderer,'team-target-retry')
    assert.equal(byID(renderer,'team-target-error').length,0)
    assert.ok(recipient(renderer))
  }finally{await act(async()=>renderer.unmount())}
})

test('offline and unsupported servers show an explanation without any target request',async()=>{
  for(const patch of [{connected:false},{health:{ok:true}}]){
    reset(patch)
    const {renderer}=await renderPicker()
    try{
      assert.deepEqual(fixture.reads,[])
      assert.equal(byID(renderer,'team-target-error').length,1)
      assert.equal(recipient(renderer),undefined)
      assert.ok(byID(renderer,'team-target-picker-close').length)
    }finally{await act(async()=>renderer.unmount())}
  }
})

test('switching connection ignores stale recipient results without clearing the new loading state',async()=>{
  reset()
  const initial=fixture.client.teamNetworkGet, old=deferred(), fresh=deferred()
  let reads=0
  fixture.client.teamNetworkGet=(base,endpoint)=>endpoint==='/v1/health'?(++reads===1?old.promise:fresh.promise):initial(base,endpoint)
  const {renderer}=await renderPicker()
  try{
    await act(async()=>store.setState({profileGeneration:2}))
    assert.equal(reads,2)
    await act(async()=>old.reject(new Error('Old connection failed')))
    assert.equal(byID(renderer,'team-target-loading').length,1)
    assert.equal(byID(renderer,'team-target-error').length,0)
    await act(async()=>fresh.resolve({hub_id:'hub',capabilities:{team_messages_v1:{available:true,version:1}}}))
    assert.ok(recipient(renderer))
  }finally{await act(async()=>renderer.unmount())}
})

test('changed Hub identity cannot populate a recipient picker',async()=>{
  reset()
  const initial=fixture.client.teamNetworkGet
  fixture.client.teamNetworkGet=(base,endpoint)=>endpoint==='/v1/health'?Promise.resolve({hub_id:'other-hub',capabilities:{team_messages_v1:{available:true,version:1}}}):initial(base,endpoint)
  const {renderer}=await renderPicker()
  try{
    assert.match(texts(renderer),/different Hub identity/)
    assert.equal(recipient(renderer),undefined)
  }finally{await act(async()=>renderer.unmount())}
})

test('same-profile validation refresh reloads recipients and keeps late old results fenced',async()=>{
  reset()
  const initial=fixture.client.teamNetworkGet, old=deferred(), fresh=deferred()
  let reads=0
  fixture.client.teamNetworkGet=(base,endpoint)=>endpoint==='/v1/health'?(++reads===1?old.promise:fresh.promise):initial(base,endpoint)
  const {renderer}=await renderPicker()
  try{
    await act(async()=>{fixture.client.validationRevision++;store.setState({health:health()})})
    assert.equal(reads,2)
    await act(async()=>old.reject(new Error('Old validation expired')))
    assert.equal(byID(renderer,'team-target-loading').length,1)
    await act(async()=>fresh.resolve({hub_id:'hub',capabilities:{team_messages_v1:{available:true,version:1}}}))
    assert.ok(recipient(renderer))
  }finally{await act(async()=>renderer.unmount())}
})

test('typing @@ opens the server picker, selection creates exact draft spans, and Send receives structured recipient',async()=>{
  reset()
  const renderer=await render()
  try{
    await type(renderer,'@')
    await type(renderer,'@@')
    assert.equal(byID(renderer,'team-target-inline').length,1)
    assert.equal(renderer.root.findAllByType('Modal').length,0)
    assert.ok(recipient(renderer))
    await act(async()=>{const select=recipient(renderer).props.onPress;select();select()})
    assert.equal(store.getState().drafts.chat,'@@Mac Studio ')
    const references=store.getState().teamReferencesBySession.chat
    assert.deepEqual(references,[{kind:'recipient',recipient_kind:'server',team_id:'team',target_id:'remote-node',display_name_snapshot:'Mac Studio',source_text_start:0,source_text_end:12,grant_intent:true}])
    assert.deepEqual(store.getState().chatReferencesBySession.chat,[])
    assert.equal(byID(renderer,'composer-team-references').length,0)
    const input = byID(renderer,'chat-composer-input')[0]
    assert.ok(input.findAllByType('Text').some(node => node.children.includes('@@Mac Studio') && node.props.style?.backgroundColor))
    assert.equal(fixture.keyboardDismisses,0)
    assert.equal(renderer.root.findAllByType('Modal').length,0)
    await type(renderer,'@@Mac Studio Please check the renderer.')
    await click(renderer,'chat-send')
    assert.equal(fixture.sends.length,1)
    assert.deepEqual(fixture.sends[0][3].teamReferences,references)
    assert.equal(fixture.sends[0][3].admittedDraft,'@@Mac Studio Please check the renderer.')
    assert.deepEqual(fixture.sends[0][3].chatReferences,[])
  }finally{await act(async()=>renderer.unmount())}
})

test('backspace at a recipient boundary removes the complete token and its grant',async()=>{
  reset()
  const renderer=await render()
  try{
    await type(renderer,'ask @@')
    await act(async()=>recipient(renderer).props.onPress())
    assert.equal(store.getState().drafts.chat,'ask @@Mac Studio ')
    const input=byID(renderer,'chat-composer-input')[0]
    await act(async()=>input.props.onSelectionChange({nativeEvent:{selection:{start:16,end:16}}}))
    await type(renderer,'ask @@Mac Studi ')
    assert.deepEqual(store.getState().teamReferencesBySession.chat,[])
    assert.equal(store.getState().drafts.chat,'ask ')
    await click(renderer,'chat-send')
    assert.deepEqual(fixture.sends[0][3].teamReferences,[])
  }finally{await act(async()=>renderer.unmount())}
})

test('editing inside a selected @@ name revokes it instead of silently routing changed text',async()=>{
  reset()
  const renderer=await render()
  try{
    await type(renderer,'@@')
    await act(async()=>recipient(renderer).props.onPress())
    await type(renderer,'@@Mac Studio altered ')
    assert.equal(store.getState().teamReferencesBySession.chat.length,1,'Text after the selected token keeps its exact target')
    await type(renderer,'@@Mac StXdio altered ')
    assert.deepEqual(store.getState().teamReferencesBySession.chat,[])
  }finally{await act(async()=>renderer.unmount())}
})

test('unsupported @@ explains capability requirements without disguising the token as local @Chat',async()=>{
  reset({health:{ok:true}})
  const renderer=await render()
  try{
    await type(renderer,'@@')
    assert.equal(byID(renderer,'team-target-error').length,1)
    assert.deepEqual(fixture.reads,[])
    assert.deepEqual(store.getState().chatReferencesBySession.chat,[])
    await click(renderer,'team-target-picker-close')
    assert.equal(renderer.root.findAllByType('Modal').length,0)
    assert.equal(store.getState().drafts.chat,'@@')
  }finally{await act(async()=>renderer.unmount())}
})

function withLocalChats(){
  const value=health()
  value.capabilities.cross_chat_handoffs_v1={available:true,version:7,actions:['route','instruction','request_reply','final_result'],supported_target_backends:['codex','claude'],features:{durable_route_grants:true,agent_cross_chat_routes:true,agent_ambient_local_handoffs:false,route_hint_mentions:true},agent_routes:{client_capability:'agent_cross_chat_routes_v2',policy:'default_deny',actions:['instruction','request_reply']}}
  return value
}

for(const entry of ['button','second @'])test(`local picker switches to Team Network via ${entry} within the same composer`,async()=>{
  reset({health:withLocalChats()})
  const renderer=await render()
  try{
    await type(renderer,'@')
    assert.equal(byID(renderer,'chat-target-inline').length,1)
    assert.equal(byID(renderer,'chat-target-search').length,0)
    if(entry==='button')await click(renderer,'chat-target-team-network')
    else await type(renderer,'@@Mac')
    assert.equal(renderer.root.findAllByType('Modal').length,0)
    assert.equal(byID(renderer,'team-target-inline').length,1)
    assert.equal(byID(renderer,'team-target-search').length,0)
    assert.ok(recipient(renderer))
    await act(async()=>recipient(renderer).props.onPress())
    assert.equal(store.getState().drafts.chat,'@@Mac Studio ')
    assert.equal(store.getState().teamReferencesBySession.chat.length,1)
    assert.equal(fixture.keyboardDismisses,0)
  }finally{await act(async()=>renderer.unmount())}
})

test('selected @ remains inline between emoji and suffix and sends exact UTF-16 offsets',async()=>{
  resetRoutes()
  const renderer=await render()
  try{
    await type(renderer,'🧭  tail')
    const input=()=>byID(renderer,'chat-composer-input')[0]
    await act(async()=>input().props.onSelectionChange({nativeEvent:{selection:{start:3,end:3}}}))
    await type(renderer,'🧭 @tar tail')
    await click(renderer,'chat-target-target')
    const expected='🧭 @Chat target tail'
    assert.equal(store.getState().drafts.chat,expected)
    assert.equal(byID(renderer,'chat-target-inline').length,0)
    assert.equal(byID(renderer,'composer-chat-references').length,0)
    assert.ok(input().findAllByType('Text').some(n=>n.children.includes('@Chat target') && n.props.style?.backgroundColor))
    await type(renderer,'Here: '+expected)
    await click(renderer,'chat-send')
    assert.deepEqual(fixture.sends[0][3].chatReferences,[{session_id:'target',display_title_snapshot:'Chat target',source_text_start:9,source_text_end:21,action:'route',grant_intent:true}])
    assert.equal(fixture.sends[0][3].admittedDraft,'Here: '+expected)
  }finally{await act(async()=>renderer.unmount())}
})

test('a disconnected photo keeps its retry action in the original draft', async () => {
  const retries = []
  const failed = { uri: 'file:///draft.png', name: 'draft.png', type: 'image/png', error: 'The connection was interrupted. Please try again.', failureKind: 'connection' }
  reset({ drafts: {chat: 'Keep this note'}, uploadFailed: {chat: [failed]}, attachFiles: (...args) => retries.push(args) })
  const renderer = await render()
  try {
    const retry = () => renderer.root.findAll(node => node.type === 'Pressable' && node.props.accessibilityLabel === 'Retry draft.png')[0]
    assert.match(JSON.stringify(renderer.toJSON()), /Retry · Connection lost/)
    await act(async () => store.setState({connected: false}))
    assert.equal(retry().props.disabled, true)
    assert.match(JSON.stringify(renderer.toJSON()), /Reconnect to retry/)
    await act(async () => store.setState({connected: true}))
    await act(async () => retry().props.onPress())
    assert.equal(retries.length, 1)
    assert.equal(retries[0][0][0].uri, failed.uri)
    assert.equal(store.getState().drafts.chat, 'Keep this note')
    assert.equal(fixture.sends.length, 0)
  } finally { await act(async () => renderer.unmount()) }
})

test('native image paste stages once for this chat, preserves its text, and prevents a partial send',async()=>{
  const uploads=[]
  reset({drafts:{chat:'Keep this note'}, attachFiles:(...args)=>uploads.push(args)})
  const renderer=await render()
  try{
    const receiver=renderer.root.findByType('ComposerImagePaste')
    assert.equal(receiver.props.enabled,true)
    const pasted={uri:'file:///private/tmp/example.png',name:'pasted-image.png',type:'image/png',size:530}
    await act(async()=>receiver.props.onPreparing(true))
    assert.equal(byID(renderer,'composer-image-preparing').length,1)
    assert.equal(byID(renderer,'chat-send')[0].props.disabled,true)
    await act(async()=>{receiver.props.onImagePaste(pasted);receiver.props.onPreparing(false)})
    assert.deepEqual(uploads,[[[pasted],1,'chat']])
    assert.equal(store.getState().drafts.chat,'Keep this note')
    assert.equal(fixture.sends.length,0)
    assert.equal(fixture.nativeClears,0)
    assert.equal(byID(renderer,'composer-image-preparing').length,0)
    await act(async()=>store.setState({selectedSessionId:'another'}))
    await act(async()=>receiver.props.onImagePaste(pasted))
    assert.equal(uploads.length,1)
  }finally{await act(async()=>renderer.unmount())}
})

test('a failed hardware image paste offers one explicit retry and preserves the active draft', async () => {
  const uploads = []
  const draft = 'Keep this selection'
  reset({drafts:{chat:draft}, attachFiles:(...args)=>uploads.push(args)})
  const renderer = await render()
  let reads = 0
  const image = {uri:'file:///private/tmp/retry.png',name:'pasted-image.png',type:'image/png'}
  fixture.readClipboard = async () => { reads++; return {files:[image],failures:0} }
  const receiver = renderer.root.findByType('ComposerImagePaste')
  const failBatch = () => act(async () => {
    receiver.props.onPreparing(true)
    receiver.props.onPreparing(true)
    receiver.props.onError('Could not coerce item')
    receiver.props.onPreparing(false)
    receiver.props.onError('Paste permission')
    receiver.props.onPreparing(false)
  })
  try {
    const input = byID(renderer,'chat-composer-input')[0]
    await act(async()=>input.props.onSelectionChange({nativeEvent:{selection:{start:5,end:9}}}))
    await failBatch()
    assert.equal(byID(renderer,'composer-image-paste-recovery').length,1)
    assert.equal(byID(renderer,'composer-image-paste-retry').length,1)
    assert.equal(byID(renderer,'composer-image-preparing').length,0)
    assert.deepEqual(fixture.alerts,[])
    await click(renderer,'composer-image-paste-dismiss')
    assert.equal(byID(renderer,'composer-image-paste-recovery').length,0)
    assert.equal(reads,0)
    await failBatch()
    await click(renderer,'composer-image-paste-retry')
    assert.equal(reads,1)
    assert.deepEqual(uploads,[[[image],1,'chat']])
    assert.equal(byID(renderer,'composer-image-paste-recovery').length,0)
    assert.equal(byID(renderer,'chat-composer-input')[0],input)
    assert.equal(store.getState().drafts.chat,draft)
    assert.equal(fixture.nativeClears,0)
    assert.equal(fixture.nativeBlurs,0)
    assert.deepEqual(fixture.sends,[])
  } finally { delete fixture.readClipboard; await act(async()=>renderer.unmount()) }
})

test('a partly successful hardware paste never retries images already attached', async () => {
  const uploads = []
  reset({attachFiles:(...args)=>uploads.push(args)})
  const renderer = await render()
  const receiver = renderer.root.findByType('ComposerImagePaste')
  const image = {uri:'file:///partial.jpg',name:'pasted-image.jpeg',type:'image/jpeg'}
  try {
    await act(async () => {
      receiver.props.onPreparing(true)
      receiver.props.onPreparing(true)
      receiver.props.onError('Unreadable')
      receiver.props.onPreparing(false)
    })
    assert.equal(byID(renderer,'composer-image-paste-recovery').length,0)
    await act(async () => {
      receiver.props.onImagePaste(image)
      receiver.props.onPreparing(false)
    })
    assert.deepEqual(uploads,[[[image],1,'chat']])
    assert.equal(byID(renderer,'composer-image-paste-retry').length,0)
    assert.match(texts(renderer),/Some images could not be pasted/)
    await click(renderer,'composer-image-paste-dismiss')
    assert.equal(byID(renderer,'composer-image-paste-recovery').length,0)
    assert.deepEqual(fixture.alerts,[])
  } finally { await act(async()=>renderer.unmount()) }
})

test('a captured hardware-paste retry cannot open the clipboard in a replacement composer', async () => {
  reset()
  const first = await render()
  const receiver = first.root.findByType('ComposerImagePaste')
  let reads = 0
  fixture.readClipboard = async () => { reads++; return {files:[],failures:0,cancelled:true} }
  let next
  try {
    await act(async () => {
      receiver.props.onPreparing(true)
      receiver.props.onError('Unreadable')
      receiver.props.onPreparing(false)
    })
    const retry = byID(first,'composer-image-paste-retry')[0].props.onPress
    await act(async()=>first.unmount())
    next = await render()
    await act(async()=>retry())
    assert.equal(reads,0)
    assert.equal(byID(next,'composer-image-paste-recovery').length,0)
    assert.deepEqual(fixture.alerts,[])
  } finally { delete fixture.readClipboard; if(next) await act(async()=>next.unmount()); else await act(async()=>first.unmount()) }
})

test('Paste image from Add uses the same attachment path and ignores a stale clipboard read',async()=>{
  const uploads=[]
  reset({attachFiles:(...args)=>uploads.push(args)})
  const renderer=await render()
  const image={uri:'file:///private/tmp/photo.jpg',name:'pasted-image.jpeg',type:'image/jpeg',size:1536}
  const invoke=async()=>{
    await click(renderer,'chat-attach')
    const options=fixture.actionSheet.options.options
    assert.ok(options.includes('Paste image'))
    await act(async()=>fixture.actionSheet.callback(options.indexOf('Paste image')))
  }
  try{
    fixture.readClipboard=async()=>({files:[image],failures:0})
    await invoke()
    assert.deepEqual(uploads,[[[image],1,'chat']])
    fixture.readClipboard=async()=>({files:[],failures:0})
    await invoke()
    assert.match(JSON.stringify(fixture.alerts),/No image on the clipboard/)
    fixture.alerts.length=0
    fixture.readClipboard=async()=>({files:[],failures:0,cancelled:true})
    await invoke()
    assert.deepEqual(fixture.alerts,[])
    let resolve
    fixture.readClipboard=()=>new Promise(accept=>{resolve=accept})
    await invoke()
    await act(async()=>store.setState({profileGeneration:2}))
    await act(async()=>resolve({files:[image],failures:0}))
    assert.equal(uploads.length,1)
    assert.deepEqual(fixture.sends,[])
  }finally{delete fixture.readClipboard;await act(async()=>renderer.unmount())}
})

test('Add Paste stays with the mounted iOS chat and quietly releases the composer when its chooser closes',async()=>{
  const uploads=[]
  reset({attachFiles:(...args)=>uploads.push(args)})
  const renderer=await render()
  try{
    const ref=renderer.root.findByType('ComposerImagePaste').props.receiverRef
    let resolve,requests=0
    const receiver={readImages(title){
      assert.equal(this,receiver)
      assert.equal(title,'Paste image')
      requests++
      return new Promise(accept=>{resolve=accept})
    }}
    ref.current=receiver
    fixture.readClipboard=()=>assert.fail('global pasteboard reader used instead of the mounted receiver')
    const open=async()=>{
      await click(renderer,'chat-attach')
      await act(async()=>fixture.actionSheet.callback(fixture.actionSheet.options.options.indexOf('Paste image')))
    }
    await open()
    assert.equal(requests,1)
    await act(async()=>resolve({files:[],failures:0,cancelled:true}))
    await open()
    assert.equal(requests,2)
    await act(async()=>store.setState({profileGeneration:2}))
    await act(async()=>resolve({files:[{uri:'file:///old.png',name:'old.png',type:'image/png'}],failures:0}))
    assert.deepEqual(fixture.alerts,[])
    assert.deepEqual(uploads,[])
  }finally{delete fixture.readClipboard;await act(async()=>renderer.unmount())}
})

test('a mixed clipboard batch keeps the readable images and reports the failed image',async()=>{
  const uploads=[]
  reset({attachFiles:(...args)=>uploads.push(args)})
  const renderer=await render()
  try{
    const image={uri:'file:///ok.jpg',name:'pasted-image.jpg',type:'image/jpeg'}
    fixture.readClipboard=async()=>({files:[image],failures:1})
    await click(renderer,'chat-attach')
    await act(async()=>fixture.actionSheet.callback(fixture.actionSheet.options.options.indexOf('Paste image')))
    assert.deepEqual(uploads,[[[image],1,'chat']])
    assert.match(JSON.stringify(fixture.alerts),/Could not paste image/)
    assert.equal(fixture.sends.length,0)
  }finally{delete fixture.readClipboard;await act(async()=>renderer.unmount())}
})

test('a pending paste releases its Send guard during a failed switch and cannot land on a remounted composer',async()=>{
  const uploads=[]
  reset({drafts:{chat:'A draft'},attachFiles:(...args)=>uploads.push(args)})
  const first=await render()
  let second
  try{
    const receiver=first.root.findByType('ComposerImagePaste')
    await act(async()=>receiver.props.onPreparing(true))
    await act(async()=>store.setState({switchingProfileId:'other'}))
    await act(async()=>receiver.props.onPreparing(false))
    await act(async()=>store.setState({switchingProfileId:null}))
    assert.equal(byID(first,'chat-send')[0].props.disabled,false)
    let resolve
    fixture.readClipboard=()=>new Promise(accept=>{resolve=accept})
    await click(first,'chat-attach')
    await act(async()=>fixture.actionSheet.callback(fixture.actionSheet.options.options.indexOf('Paste image')))
    await act(async()=>first.unmount())
    second=await render()
    await act(async()=>resolve({files:[{uri:'file:///old.png',name:'old.png'}],failures:0}))
    assert.deepEqual(uploads,[])
    assert.equal(byID(second,'chat-send')[0].props.disabled,false)
  }finally{delete fixture.readClipboard;if(second)await act(async()=>second.unmount());else await act(async()=>first.unmount())}
})

test('Add menu exposes a direct server recipient picker without requiring typed sigils',async()=>{
  reset()
  const renderer=await render()
  try{
    await click(renderer,'chat-attach')
    const index=fixture.actionSheet.options.options.indexOf('Reference a server (@@)')
    assert.ok(index>=0)
    await act(async()=>fixture.actionSheet.callback(index))
    assert.ok(recipient(renderer))
    await act(async()=>recipient(renderer).props.onPress())
    assert.equal(store.getState().drafts.chat,'@@Mac Studio ')
    assert.equal(store.getState().teamReferencesBySession.chat.length,1)
  }finally{await act(async()=>renderer.unmount())}
})

const targetSession=(id='target')=>({id,title:`Chat ${id}`,backend:'codex',folder:'Work',status:'idle'})
const route=(id='route',target='target')=>({route_id:id,revision:`opaque-${id}-revision`,alias:`Chat ${target}`,target_session_id:target,actions:['instruction','request_reply'],created_at:'2026-09-01T00:00:00Z',updated_at:'2026-09-01T00:00:00Z',target:{title:`Chat ${target}`,folder:'Work',backend:'codex',available:true,unavailable_reason:null}})
function resetRoutes(patch={}){reset({health:withLocalChats(),sessions:[{id:'chat',title:'Mobile',backend:'codex'},targetSession(),targetSession('new')],agentRoutesBySession:{chat:{routes:[route()],max_routes:2}},...patch})}
async function renderChatPicker(overrides={}){
  let renderer
  const props={visible:true,width:fixture.width,query:'',sourceSessionId:'chat',supportedTargetBackends:['codex','claude'],references:[],requestReplySupported:true,referenceLimitReached:false,onQueryChange(){},onTeamNetwork(){},onSelect(value){fixture.selected=value;return true},onClose(){},onDidDismiss(){},...overrides}
  await act(async()=>{renderer=TestRenderer.create(React.createElement(ChatTargetPicker,props))})
  return {renderer,props}
}

for(const [width,scheme] of [[320,'dark'],[834,'light']])test(`chat access picker renders granted/pending permissions and usable controls at ${width} ${scheme}`,async()=>{
  resetRoutes();fixture.width=width;fixture.scheme=scheme
  const {renderer}=await renderChatPicker()
  try{
    assert.match(texts(renderer),/Granted · Send \+ Ask/)
    assert.match(texts(renderer),/Will grant when sent · Send \+ Ask/)
    assert.doesNotMatch(texts(renderer),/opaque-route-revision/)
    assert.deepEqual(fixture.routeReads,[['chat',1]])
    const revoke=byID(renderer,'chat-route-revoke-route')[0]
    assert.equal(revoke.props.disabled,false)
    assert.ok(revoke.props.style({pressed:false}).flat().some(value=>value?.minHeight>=44))
    await act(async()=>{const choose=byID(renderer,'chat-target-new')[0].props.onPress;choose();choose()})
    assert.equal(fixture.selected.id,'new')
  }finally{await act(async()=>renderer.unmount())}
})

test('route capacity blocks only new grants; existing and already-pending targets remain available',async()=>{
  resetRoutes({agentRoutesBySession:{chat:{routes:[route()],max_routes:1}}})
  const {renderer,props}=await renderChatPicker()
  try{
    assert.equal(byID(renderer,'chat-target-new')[0].props.disabled,true)
    assert.equal(byID(renderer,'chat-target-target')[0].props.disabled,false)
    assert.equal(byID(renderer,'chat-route-capacity').length,1)
    await act(async()=>renderer.update(React.createElement(ChatTargetPicker,{...props,references:[{session_id:'new',action:'route',grant_intent:true}]})))
    assert.equal(byID(renderer,'chat-target-new')[0].props.disabled,false)
    await act(async()=>renderer.update(React.createElement(ChatTargetPicker,{...props,referenceLimitReached:true})))
    assert.equal(byID(renderer,'chat-target-target')[0].props.disabled,true)
    assert.equal(byID(renderer,'chat-route-revoke-route')[0].props.disabled,false,'Access may still be revoked when the draft reference limit is full')
  }finally{await act(async()=>renderer.unmount())}
})

test('unlimited route metadata leaves new grants available',async()=>{
  resetRoutes({agentRoutesBySession:{chat:{routes:[route()],max_routes:null}}})
  const {renderer}=await renderChatPicker()
  try{
    assert.equal(byID(renderer,'chat-target-new')[0].props.disabled,false)
    assert.equal(byID(renderer,'chat-route-capacity').length,0)
  }finally{await act(async()=>renderer.unmount())}
})

test('detached unavailable grants can be revoked with exact opaque revision and no duplicate taps',async()=>{
  const detached=route('detached','archived');detached.target.available=false
  resetRoutes({agentRoutesBySession:{chat:{routes:[detached],max_routes:4}}})
  const pending=deferred();store.setState({revokeAgentRoute:async(...args)=>{fixture.revokes.push(args);return pending.promise}})
  const {renderer}=await renderChatPicker()
  try{
    assert.equal(byID(renderer,'chat-detached-route-detached').length,1)
    assert.match(texts(renderer),/Target unavailable/)
    await act(async()=>{const revoke=byID(renderer,'chat-route-revoke-detached')[0].props.onPress;revoke();revoke()})
    assert.deepEqual(fixture.revokes,[['chat','detached','opaque-detached-revision',1]])
    await act(async()=>pending.resolve(true))
  }finally{await act(async()=>renderer.unmount())}
})

test('permission loading/errors are visible and Retry, close, and server switch all work',async()=>{
  resetRoutes({agentRouteLoadingSessionIds:new Set(['chat'])})
  let closes=0,switches=0
  const {renderer}=await renderChatPicker({onClose(){closes++},onTeamNetwork(){switches++}})
  try{
    assert.equal(byID(renderer,'chat-routes-loading').length,1)
    await act(async()=>store.setState({agentRouteLoadingSessionIds:new Set(),agentRouteErrorsBySession:{chat:'Access changed; retry.'}}))
    assert.match(texts(renderer),/Access changed; retry/)
    await click(renderer,'chat-routes-retry');assert.equal(fixture.routeReads.length,2)
    await click(renderer,'chat-target-team-network');assert.equal(switches,1)
    await click(renderer,'chat-target-picker-close');assert.equal(closes,1)
    await act(async()=>store.setState({connected:false}))
    assert.equal(byID(renderer,'chat-target-target')[0].props.disabled,true)
    assert.equal(byID(renderer,'chat-route-revoke-route')[0].props.disabled,true)
  }finally{await act(async()=>renderer.unmount())}
})

test('revalidation releases hung revoke without allowing stale callbacks or old completion to unlock the fresh request',async()=>{
  resetRoutes();const old=deferred(),fresh=deferred()
  store.setState({revokeAgentRoute:async(...args)=>{fixture.revokes.push(args);return fixture.revokes.length===1?old.promise:fresh.promise}})
  const {renderer}=await renderChatPicker()
  try{
    const stale=byID(renderer,'chat-route-revoke-route')[0].props.onPress
    await act(async()=>stale())
    await act(async()=>{fixture.client.validationRevision++;store.setState({health:withLocalChats()})})
    await act(async()=>stale());assert.equal(fixture.revokes.length,1)
    await click(renderer,'chat-route-revoke-route');assert.equal(fixture.revokes.length,2)
    await act(async()=>old.resolve(true))
    await click(renderer,'chat-route-revoke-route');assert.equal(fixture.revokes.length,2)
    await act(async()=>fresh.resolve(true))
  }finally{await act(async()=>renderer.unmount())}
})

test('rejected target selections do not lock the picker, and captured handlers cannot act after scope change',async()=>{
  resetRoutes();let selections=0
  const {renderer}=await renderChatPicker({onSelect(){selections++;return false}})
  try{
    const select=byID(renderer,'chat-target-new')[0].props.onPress
    await act(async()=>{select();select()});assert.equal(selections,2)
    await act(async()=>store.setState({profileGeneration:2}))
    await act(async()=>select());assert.equal(selections,2)
    await click(renderer,'chat-target-new');assert.equal(selections,3)
  }finally{await act(async()=>renderer.unmount())}
})

test('composer disables Send while granted access is being revoked',async()=>{
  resetRoutes({drafts:{chat:'Hello'},revokingAgentRouteIds:new Set(['chat:route'])})
  const renderer=await render()
  try{
    assert.equal(byID(renderer,'chat-send')[0].props.disabled,true)
    await act(async()=>store.setState({revokingAgentRouteIds:new Set()}))
    assert.equal(byID(renderer,'chat-send')[0].props.disabled,false)
    await click(renderer,'chat-send');assert.equal(fixture.sends.length,1)
  }finally{await act(async()=>renderer.unmount())}
})

function asyncTurn(){return {queued_id:'incoming',session_id:'chat',purpose:'cross_chat_handoff_delivery',conversation_mode:'async_route_v1',source_session_id:'target',source_title:'Mac agent',target_session_id:'chat',cross_chat_envelope_id:'envelope',prompt:'Please review the patch.',display_prompt:'Please review the patch.',file_ids:[],position:0}}
function queueHealth(){const value=withLocalChats();value.capabilities.cross_chat_handoffs_v1.version=9;value.capabilities.cross_chat_handoffs_v1.features.exact_queued_delivery_skip=true;return value}
async function renderQueue(overrides={}){
  let renderer
  const props={sessionId:'chat',profileId:'profile',profileGeneration:1,networkDisabled:false,onSent(){},...overrides}
  await act(async()=>{renderer=TestRenderer.create(React.createElement(QueueShelf,props))})
  return {renderer,props}
}
async function queueMenuAction(renderer, id, action) {
  const menu = byID(renderer, 'queued-more-' + id)[0]
  assert.equal(menu?.type, 'MenuView', 'queued actions use the row owner’s native menu')
  await act(async () => menu.props.onPressAction({ nativeEvent: { event: action } }))
}

for(const [scheme,background,border,accent,bodyColor] of [['dark','#332444','#685080','#c9b1eb','#e1c2ff'],['light','#eee5fb','#bca5dc','#664185','#542685']])test(`incoming async queue uses Mac ${scheme} purple and only exact removal, never Edit or Run now`,async()=>{
  resetRoutes({health:queueHealth(),snapshots:{chat:{queuedTurns:[asyncTurn()]}}});fixture.scheme=scheme
  const {renderer}=await renderQueue()
  try{
    assert.match(texts(renderer),/Mac agent/)
    assert.match(texts(renderer),/Please review the patch/)
    assert.doesNotMatch(texts(renderer),/starts automatically|Run now/)
    const row=byID(renderer,'queued-row-incoming')[0]
    const flatten = style => Object.assign({}, ...[style].flat(Infinity).filter(Boolean))
    assert.equal(flatten(row.props.style).backgroundColor, background)
    assert.equal(flatten(row.props.style).borderColor, border)
    assert.equal(flatten(row.props.style).borderStartColor, accent)
    const sender = row.findAllByType('Text').find(node => node.children.includes('Mac agent'))
    const prompt = row.findAllByType('Text').find(node => node.children.includes('Please review the patch.'))
    assert.equal(flatten(sender.props.style).color, accent)
    assert.equal(flatten(prompt.props.style).color, bodyColor)
    await act(async () => byID(renderer, 'queued-shelf-toggle')[0].props.onPress())
    const folded = byID(renderer, 'queued-folded-preview')[0]
    assert.equal(flatten(folded.props.style).color, bodyColor)
    await act(async () => byID(renderer, 'queued-shelf-toggle')[0].props.onPress())
    assert.equal(byID(renderer,'queued-send-now-incoming').length,0)
    assert.equal(byID(renderer,'queued-more-incoming').length,0, 'peer deliveries must not expose ordinary move, edit, or remove actions')
    assert.equal(byID(renderer,'queued-skip-incoming')[0].props.disabled,false)
    await act(async()=>{const skip=byID(renderer,'queued-skip-incoming')[0].props.onPress;skip();skip()})
    assert.deepEqual(fixture.skips,[['chat','incoming',1]])
  }finally{await act(async()=>renderer.unmount())}
})

test('incoming-only queue is visible in Composer, but unsupported exact skip stays disabled',async()=>{
  resetRoutes({snapshots:{chat:{queuedTurns:[asyncTurn()]}}})
  const renderer=await render()
  try{
    assert.equal(byID(renderer,'queued-row-incoming').length,1)
    assert.equal(byID(renderer,'queued-skip-incoming')[0].props.disabled,true)
    assert.match(byID(renderer,'queued-skip-incoming')[0].props.accessibilityHint,/Update AgentsServer/)
  }finally{await act(async()=>renderer.unmount())}
})

test('queue revalidation clears hung action and rejects old closure/completion without unlocking a new skip',async()=>{
  resetRoutes({health:queueHealth(),snapshots:{chat:{queuedTurns:[asyncTurn()]}}})
  const old=deferred(),fresh=deferred()
  store.setState({skipQueuedDelivery:async(...args)=>{fixture.skips.push(args);return fixture.skips.length===1?old.promise:fresh.promise}})
  const {renderer}=await renderQueue()
  try{
    const stale=byID(renderer,'queued-skip-incoming')[0].props.onPress
    await act(async()=>stale());assert.equal(byID(renderer,'queued-skip-incoming')[0].props.disabled,true)
    await act(async()=>{fixture.client.validationRevision++;store.setState({health:queueHealth()})})
    assert.equal(byID(renderer,'queued-skip-incoming')[0].props.disabled,false)
    await act(async()=>stale());assert.equal(fixture.skips.length,1)
    await click(renderer,'queued-skip-incoming');assert.equal(fixture.skips.length,2)
    await act(async()=>old.resolve(true));assert.equal(byID(renderer,'queued-skip-incoming')[0].props.disabled,true)
    await act(async()=>fresh.resolve(true));assert.equal(byID(renderer,'queued-skip-incoming')[0].props.disabled,false)
  }finally{await act(async()=>renderer.unmount())}
})

test('same-tick queued Save submits once and reconnect preserves unsaved editor text',async()=>{
  const turn={queued_id:'user',session_id:'chat',prompt:'Old text',file_ids:[]}
  resetRoutes({snapshots:{chat:{queuedTurns:[turn]}}})
  const pending=deferred(),updates=[]
  store.setState({updateQueued:async(...args)=>{updates.push(args);return pending.promise}})
  const {renderer}=await renderQueue()
  try{
    await queueMenuAction(renderer, 'user', 'edit')
    await act(async()=>renderer.root.findByType('TextInput').props.onChangeText('Keep this unsaved text'))
    await act(async()=>{fixture.client.validationRevision++;store.setState({health:queueHealth()})})
    assert.equal(renderer.root.findByType('TextInput').props.value,'Keep this unsaved text')
    await act(async()=>{const save=byID(renderer,'queued-save-user')[0].props.onPress;save();save()})
    assert.equal(updates.length,1)
    await act(async()=>pending.resolve(true))
  }finally{await act(async()=>renderer.unmount())}
})

test('queue editor picks a granted chat and @@ inbox inline, keeps keyboard and preserves UTF-16 spans on Save', async () => {
  const turn = { queued_id: 'user', session_id: 'chat', prompt: 'Old text', file_ids: [] }
  const updates = []
  resetRoutes({ snapshots: { chat: { queuedTurns: [turn] } }, updateQueued: async (...args) => { updates.push(args); return true } })
  const { renderer } = await renderQueue()
  const input = () => byID(renderer, 'queued-editor-user')[0]
  try {
    await queueMenuAction(renderer, 'user', 'edit')
    await act(async () => input().props.onChangeText('  🚀 @'))
    assert.equal(byID(renderer, 'chat-target-inline').length, 1)
    assert.equal(byID(renderer, 'chat-target-search').length, 0)
    assert.equal(byID(renderer, 'chat-target-new').length, 0)
    await click(renderer, 'chat-target-target')
    assert.equal(byID(renderer, 'chat-target-inline').length, 0)
    assert.match(texts(renderer), /@Chat target/)
    // Ordinary route mentions no longer duplicate their inline title in a shelf.
    assert.equal(byID(renderer, 'queued-chat-references-user').length, 0)
    await act(async () => input().props.onChangeText('  🚀 @Chat target @@Mac'))
    assert.equal(renderer.root.findAllByType('Modal').length, 0)
    await act(async () => recipient(renderer).props.onPress())
    await click(renderer, 'queued-save-user')
    assert.equal(fixture.keyboardDismisses, 0)
    assert.equal(updates.length, 1)
    const [session, queued, prompt, chats, generation, teams] = updates[0]
    assert.deepEqual([session, queued, generation], ['chat', 'user', 1])
    assert.equal(prompt, '🚀 @Chat target @@Mac Studio')
    assert.deepEqual(chats.map(r => [r.session_id, r.action, r.grant_intent, prompt.slice(r.source_text_start,r.source_text_end)]),
      [['target', 'route', true, '@Chat target']])
    assert.deepEqual(teams.map(r => [r.target_id, prompt.slice(r.source_text_start, r.source_text_end)]), [['remote-node', '@@Mac Studio']])
  } finally { await act(async () => renderer.unmount()) }
})

test('queue editing rejects a revoked grant at selection and rechecks a newly selected route at Save', async () => {
  const turn = { queued_id: 'user', session_id: 'chat', prompt: 'Old text', file_ids: [] }
  const updates = []
  resetRoutes({ snapshots: { chat: { queuedTurns: [turn] } }, updateQueued: async (...args) => { updates.push(args); return true } })
  const { renderer } = await renderQueue()
  try {
    await queueMenuAction(renderer, 'user', 'edit')
    await act(async () => byID(renderer, 'queued-editor-user')[0].props.onChangeText('Ask @'))
    const stale = byID(renderer, 'chat-target-target')[0].props.onPress
    await act(async () => store.setState({ agentRoutesBySession: { chat: { routes: [], max_routes: 2 } } }))
    await act(async () => stale())
    assert.equal(byID(renderer, 'queued-editor-user')[0].props.value, 'Ask @')
    await act(async () => store.setState({ agentRoutesBySession: { chat: { routes: [route()], max_routes: 2 } } }))
    await click(renderer, 'chat-target-target')
    await act(async () => store.setState({ agentRoutesBySession: { chat: { routes: [], max_routes: 2 } } }))
    await click(renderer, 'queued-save-user')
    assert.equal(updates.length, 0)
    assert.equal(fixture.alerts.at(-1)?.[0], 'Chat access changed')
    assert.equal(byID(renderer, 'queued-editor-user').length, 1)
  } finally { await act(async () => renderer.unmount()) }
})

test('offline remote server inbox remains selectable and its offline state is explained',async()=>{
  reset();const original=fixture.client.teamNetworkGet
  fixture.client.teamNetworkGet=async(...args)=>{const value=await original(...args);if(value.servers)value.servers[0].status='offline';return value}
  const {renderer}=await renderPicker()
  try{assert.match(texts(renderer),/Offline · inbox available/);assert.ok(recipient(renderer));await act(async()=>recipient(renderer).props.onPress());assert.equal(fixture.selected.target.recipient_kind,'server')}
  finally{await act(async()=>renderer.unmount())}
})

function aliasesHealth(){const value=health();value.capabilities.team_bulletin_alias_v1={available:true,version:1,mention:'@@bulletin',legacy_mention:'@@all'};value.capabilities.team_all_servers_alias_v1={available:true,version:1,mention:'@@all',recipient_kind:'all_servers',max_recipients_per_message:64};return value}
test('Team aliases stay distinct, searchable by exact sigil, and stale rows cannot select after capability loss',async()=>{
  reset({health:aliasesHealth()});const original=fixture.client.teamNetworkGet
  fixture.client.teamNetworkGet=async(...args)=>{const value=await original(...args);if(args[1]==='/v1/health')value.capabilities.team_all_servers_alias_v1=aliasesHealth().capabilities.team_all_servers_alias_v1;return value}
  let selections=0
  const {renderer,props}=await renderPicker({onSelect(value){fixture.selected=value;selections++;return true}})
  try{
    assert.match(texts(renderer),/All server inboxes/);assert.match(texts(renderer),/@@bulletin/)
    const old=renderer.root.findAllByType('Pressable').find(node=>node.props.accessibilityLabel==='Reference All servers in My team').props.onPress
    await act(async()=>renderer.update(React.createElement(TeamTargetPicker,{...props,query:'@@bulletin'})))
    assert.equal(renderer.root.findAllByType('Pressable').filter(node=>node.props.accessibilityLabel==='Reference All servers in My team').length,0)
    await act(async()=>renderer.update(React.createElement(TeamTargetPicker,props)))
    await act(async()=>store.setState({health:health()}))
    await act(async()=>old());assert.equal(selections,0)
    await act(async()=>recipient(renderer).props.onPress());assert.equal(selections,1)
  }finally{await act(async()=>renderer.unmount())}
})

test('captured server row cannot select after same-profile recipient reload and empty discovery has working Refresh',async()=>{
  reset();let selections=0
  const {renderer}=await renderPicker({onSelect(){selections++;return true}})
  try{
    const old=recipient(renderer).props.onPress
    await act(async()=>{fixture.client.validationRevision++;store.setState({health:health()})})
    await act(async()=>old());assert.equal(selections,0)
    await act(async()=>recipient(renderer).props.onPress());assert.equal(selections,1)
  }finally{await act(async()=>renderer.unmount())}
  reset();const original=fixture.client.teamNetworkGet;let empty=true
  fixture.client.teamNetworkGet=async(...args)=>{const value=await original(...args);if(empty&&value.servers)value.servers=[];return value}
  const second=await renderPicker()
  try{assert.equal(byID(second.renderer,'team-target-refresh').length,1);empty=false;await click(second.renderer,'team-target-refresh');assert.ok(recipient(second.renderer))}
  finally{await act(async()=>second.renderer.unmount())}
})

const queueItem = (id, prompt, position = 0, patch = {}) => ({
  queued_id: id, session_id: 'chat', prompt, display_prompt: prompt, file_ids: [], position, ...patch,
})

test('a pending native Claude follow-up allows only explicit Send now and Remove', async () => {
  resetRoutes({ sessions: [{ id: 'chat', title: 'Chat', backend: 'claude' }], activeSessionIds: new Set(['chat']),
    snapshots: { chat: { queuedTurns: [
      queueItem('first', 'Follow up', 0, { claude_followup_pending: true }),
      queueItem('second', 'Later', 1),
    ] } } })
  const { renderer } = await renderQueue()
  try {
    for (const folded of [true, false]) {
      if (!folded) await click(renderer, 'queued-shelf-toggle')
      assert.match(texts(renderer), /Waiting for Claude/)
      assert.equal(byID(renderer, 'queued-send-now-first')[0].props.disabled, false)
      assert.deepEqual(byID(renderer, 'queued-more-first')[0].props.actions.map(action => action.id), ['remove'])
    }
    assert.equal(byID(renderer, 'queued-send-now-second')[0].props.disabled, true)
  } finally { await act(async () => renderer.unmount()) }
})

function assertQueueAction(renderer, id, label, accessibilityLabel) {
  const buttons = byID(renderer, 'queued-send-now-' + id)
  assert.equal(buttons.length, 1, 'each displayed queue item has one primary action')
  const [button] = buttons
  assert.equal(button.props.accessibilityRole, 'button')
  assert.equal(button.props.accessibilityLabel, accessibilityLabel)
  assert.equal(button.findAll(node => ['CornerDownRight', 'Send', 'ActivityIndicator'].includes(node.type)).length, 0,
    'the action and its progress states are text only')
  const target = flattenStyle(button.props.style({ pressed: false }))
  assert.ok(target.minWidth >= 44 && target.minHeight >= 44, 'the primary action has a full-size touch target')
  const [text] = byID(renderer, 'queued-run-label-' + id)
  assert.equal(text.children.join(''), label)
  const face = flattenStyle(text.parent.props.style)
  assert.ok(face.borderWidth > 0 && face.borderRadius > 0, 'the label is inside a visibly outlined button')
}

for (const [backend, running, label] of [
  ['codex', false, 'Send now'], ['codex', true, 'Steer'],
  ['claude', false, 'Send now'], ['claude', true, 'Send now'],
]) test(`${backend} ${running ? 'active' : 'idle'} queue provides ${label} for its visible message`, async () => {
  const calls = []
  resetRoutes({ sessions: [{ id: 'chat', title: 'Chat', backend }], activeSessionIds: new Set(running ? ['chat'] : []),
    snapshots: { chat: { queuedTurns: [queueItem('first', 'Look into this'), queueItem('second', 'Later', 1)] } },
    runQueuedNow: async (...args) => { calls.push(args); return true } })
  const { renderer } = await renderQueue()
  try {
    assert.equal(byID(renderer, 'queued-shelf-toggle')[0].props.accessibilityState.expanded, false)
    assert.equal(byID(renderer, 'queued-folded-preview')[0].children.join(''), 'Look into this')
    const accessibilityLabel = label === 'Steer' ? 'Steer current turn' : 'Send queued message now'
    assertQueueAction(renderer, 'first', label, accessibilityLabel)
    assert.equal(byID(renderer, 'queued-more-first').length, 1)
    for (const id of ['queued-more-second', 'queued-row-second', 'queued-send-now-second']) assert.equal(byID(renderer, id).length, 0)
    await click(renderer, 'queued-send-now-first')
    assert.deepEqual(calls, [['chat', 'first', 1]])
    await click(renderer, 'queued-shelf-toggle')
    assert.equal(byID(renderer, 'queued-row-second').length, 1)
    assertQueueAction(renderer, 'first', label, accessibilityLabel)
    assertQueueAction(renderer, 'second', label, accessibilityLabel)
  } finally { await act(async () => renderer.unmount()) }
})

test('overflow actions target their exact queue item and discard obsolete menu selections', async () => {
  const first = queueItem('a', 'First')
  const middle = queueItem('b', 'Middle', 1)
  const last = queueItem('c', 'Last', 2)
  const calls = []
  resetRoutes({ snapshots: { chat: { queuedTurns: [first, middle, last] } },
    moveQueued: async (...args) => { calls.push(['move', ...args]); return true },
    removeQueued: async (...args) => { calls.push(['remove', ...args]); return true } })
  const { renderer } = await renderQueue()
  try {
    await click(renderer, 'queued-shelf-toggle')
    const menu = byID(renderer, 'queued-more-b')[0]
    assert.deepEqual(menu.props.actions.map(action => action.id), ['edit', 'up', 'down', 'remove'])
    assert.equal(byID(renderer, 'queued-more-a')[0].props.actions.find(action => action.id === 'up').attributes.disabled, true)
    assert.equal(byID(renderer, 'queued-more-c')[0].props.actions.find(action => action.id === 'down').attributes.disabled, true)
    for (const action of ['up', 'down', 'remove']) await queueMenuAction(renderer, 'b', action)
    assert.deepEqual(calls, [
      ['move', 'chat', 'b', 'up', 1], ['move', 'chat', 'b', 'down', 1], ['remove', 'chat', 'b', 1],
    ])
    const stale = menu.props.onPressAction
    await act(async () => store.setState({ snapshots: { chat: { queuedTurns: [first, { ...asyncTurn(), queued_id: 'b' }, last] } } }))
    await act(async () => stale({ nativeEvent: { event: 'remove' } }))
    await act(async () => store.setState({ snapshots: { chat: { queuedTurns: [first, last] } } }))
    await act(async () => stale({ nativeEvent: { event: 'remove' } }))
    const priorProfile = byID(renderer, 'queued-more-c')[0].props.onPressAction
    await act(async () => store.setState({ profileGeneration: 2 }))
    await act(async () => priorProfile({ nativeEvent: { event: 'remove' } }))
    assert.equal(calls.length, 3, 'a dismissed item or a previous profile must never mutate the current queue')
  } finally { await act(async () => renderer.unmount()) }
})

test('a scheduled send has one disabled status control in either queue layout', async () => {
  const item = queueItem('auto', 'Selected message', 0, { send_when_idle: true })
  let calls = 0
  resetRoutes({ snapshots: { chat: { queuedTurns: [item] } }, runQueuedNow: async () => { calls++; return true } })
  const { renderer } = await renderQueue()
  try {
    for (const folded of [true, false]) {
      assert.equal(byID(renderer, 'queued-shelf-toggle')[0].props.accessibilityState.expanded, !folded)
      assertQueueAction(renderer, 'auto', 'Will send', 'Will send automatically')
      const button = byID(renderer, 'queued-send-now-auto')[0]
      assert.equal(button.props.disabled, true)
      await act(async () => button.props.onPress())
      assert.equal(byID(renderer, 'queued-run-status').length, 0)
      await click(renderer, 'queued-shelf-toggle')
    }
    assert.equal(calls, 0)
  } finally { await act(async () => renderer.unmount()) }
})

test('a folded delivery-uncertain user message keeps its warning and visible target', async () => {
  const turn = queueItem('uncertain', 'May have sent already', 0, { paused: true, pause_reason: 'delivery_uncertain' })
  resetRoutes({ snapshots: { chat: { queuedTurns: [turn] } }, queuedRunStatus: {
    chat: { queued_id: turn.queued_id, delivery_uncertain: true, tone: 'error', message: 'Delivery unconfirmed' },
  } })
  const { renderer } = await renderQueue()
  try {
    assert.equal(byID(renderer, 'queued-shelf-toggle')[0].props.accessibilityState.expanded, true)
    const prompt = byID(renderer, 'queued-row-uncertain')[0].findAll(node => node.type === 'Pressable' && node.props.accessibilityLabel === 'Edit queued message')[0]
    assert.match(prompt.props.accessibilityValue.text, /May have sent already.*Delivery unconfirmed/)
    await click(renderer, 'queued-shelf-toggle')
    assert.match(byID(renderer, 'queued-shelf-toggle')[0].props.accessibilityValue.text, /May have sent already.*Delivery unconfirmed/)
    assert.equal(byID(renderer, 'queued-row-uncertain').length, 0)
    assert.equal(byID(renderer, 'queued-folded-preview')[0].children.join(''), 'May have sent already')
    assert.match(texts(renderer), /Delivery unconfirmed/)
    assert.equal(byID(renderer, 'queued-run-status').length, 0, 'the queue row already explains the fence')
    assert.equal(byID(renderer, 'queued-send-now-uncertain').length, 0, 'the server refuses to replay a fenced send')
    assert.equal(byID(renderer, 'queued-more-uncertain').length, 1)
  } finally { await act(async () => renderer.unmount()) }
})

test('file-only queue preview and retries remain bound to the same item across expansion', async () => {
  const attachment = queueItem('files', '', 0, { file_ids: ['photo-a', 'photo-b'] })
  const later = queueItem('later', 'Different work', 1)
  const calls = []
  resetRoutes({ snapshots: { chat: { queuedTurns: [attachment, later] } }, runQueuedNow: async (_session, id) => {
    calls.push(id)
    store.setState({ queuedRunStatus: { chat: { queued_id: id, tone: 'error', message: 'Temporarily unavailable' } } })
    return false
  } })
  const { renderer } = await renderQueue()
  try {
    assert.equal(byID(renderer, 'queued-folded-preview')[0].children.join(''), 'Attachments (2)')
    assert.equal(byID(renderer, 'queued-send-now-files')[0].props.accessibilityValue.text, 'Attachments (2)')
    await click(renderer, 'queued-send-now-files')
    assert.match(texts(renderer), /Temporarily unavailable/)
    await click(renderer, 'queued-shelf-toggle')
    const firstRow = byID(renderer, 'queued-row-files')[0]
    assert.ok(firstRow.findAllByType('Text').some(node => node.children.includes('Attachments (2)')))
    assert.equal(firstRow.findAll(node => node.type === 'View' && node.props.testID === 'queued-run-status').length, 1)
    await click(renderer, 'queued-send-now-files')
    assert.deepEqual(calls, ['files', 'files'])
  } finally { await act(async () => renderer.unmount()) }
})

test('Run now immediately acknowledges one request without moving the timeline or keyboard', async () => {
  const first = queueItem('a', 'First request')
  const second = queueItem('b', 'Second request', 1)
  const calls = []
  let resolve, scrolls = 0
  resetRoutes({ snapshots: { chat: { queuedTurns: [first, second] } },
    runQueuedNow: (...args) => { calls.push(args); return new Promise(done => { resolve = done }) } })
  const renderer = await render({ onSent: () => { scrolls++ } })
  try {
    const one = id => byID(renderer, id)[0]
    const label = id => one('queued-run-label-' + id).children.join('')
    const button = id => one('queued-send-now-' + id)
    assert.equal(one('queued-shelf-toggle').props.accessibilityState.expanded, false)
    assert.equal(byID(renderer, 'queued-send-now-b').length, 0)
    await click(renderer, 'queued-shelf-toggle')
    assert.equal(label('a'), 'Send now')
    assert.equal(button('a').props.accessibilityState.busy, false)
    const originalPress = button('a').props.onPress
    await act(async () => { originalPress(); originalPress() })
    assert.deepEqual(calls, [['chat', 'a', 1]])
    assertQueueAction(renderer, 'a', 'Sending…', 'Sending…')
    assert.equal(button('a').props.accessibilityState.busy, true)
    assert.equal(label('b'), 'Send now')
    assert.equal(button('b').props.disabled, true)
    assert.equal(button('b').props.accessibilityState.busy, false)
    await act(async () => store.setState({ pendingQueuedRunIds: new Set(['a']),
      snapshots: { chat: { queuedTurns: [{ ...first, paused: true, pause_reason: 'delivery_uncertain' }, second] } } }))
    assert.doesNotMatch(texts(renderer), /Delivery unconfirmed/)
    await act(async () => {
      store.setState({ pendingQueuedRunIds: new Set(), snapshots: { chat: { queuedTurns: [second] } } })
      resolve(true)
    })
    assert.equal(byID(renderer, 'queued-send-now-a').length, 0)
    assert.equal(button('b').props.disabled, false)
    assert.equal(scrolls, 0)
    assert.equal(fixture.keyboardDismisses, 0)
    assert.deepEqual(fixture.alerts, [])
  } finally { await act(async () => renderer.unmount()) }
})

test('folded shelf previews its exact target and a fast second tap cannot send the replacement', async () => {
  const first = queueItem('a', 'Visible target')
  const second = queueItem('b', 'Next target', 1)
  const calls = []
  resetRoutes({ snapshots: { chat: { queuedTurns: [first, second] } },
    runQueuedNow: async (_sessionId, id) => {
      calls.push(id)
      store.setState({ snapshots: { chat: { queuedTurns: [second] } } })
      return true
    } })
  const { renderer } = await renderQueue()
  try {
    const one = id => byID(renderer, id)[0]
    assert.equal(one('queued-shelf-toggle').props.accessibilityState.expanded, false)
    assert.equal(one('queued-folded-preview').children.join(''), 'Visible target')
    assert.equal(byID(renderer, 'queued-send-now-a').length, 1)
    assert.equal(byID(renderer, 'queued-send-now-b').length, 0)
    await act(async () => one('queued-send-now-a').props.onPress())
    assert.equal(one('queued-folded-preview').children.join(''), 'Next target')
    await act(async () => one('queued-send-now-b').props.onPress())
    assert.deepEqual(calls, ['a'])
    await act(async () => one('queued-shelf-toggle').props.onPress())
    assert.equal(byID(renderer, 'queued-folded-preview').length, 0)
    assert.equal(byID(renderer, 'queued-row-b').length, 1)
  } finally { await act(async () => renderer.unmount()) }
})

test('queue control shows confirmed startup, preserves failures and allows retry after a paused promotion', async () => {
  const first = queueItem('start', 'Starting work', 0, { promoted: true })
  const second = queueItem('b', 'Later', 1)
  let calls = 0
  resetRoutes({ snapshots: { chat: { queuedTurns: [first, second] } }, runQueuedNow: async () => {
    calls++
    store.setState({ queuedRunStatus: { chat: { queued_id: 'start', tone: 'error', message: 'Admission rejected' } } })
    return false
  } })
  const { renderer } = await renderQueue()
  try {
    const one = id => byID(renderer, id)[0]
    assertQueueAction(renderer, 'start', 'Starting…', 'Starting…')
    assert.equal(one('queued-send-now-start').props.disabled, true)
    if (!one('queued-shelf-toggle').props.accessibilityState.expanded) await click(renderer, 'queued-shelf-toggle')
    assert.equal(one('queued-send-now-b').props.disabled, true)
    await act(async () => store.setState({ snapshots: { chat: { queuedTurns: [{ ...first, paused: true, pause_reason: 'stopped' }, second] } } }))
    assert.equal(one('queued-run-label-start').children.join(''), 'Send now')
    await act(async () => one('queued-send-now-start').props.onPress())
    assert.equal(calls, 1)
    assert.equal(one('queued-run-status').props.accessibilityRole, 'alert')
    assert.match(texts(renderer), /Admission rejected/)
    assert.equal(one('queued-send-now-start').props.disabled, false)
  } finally { await act(async () => renderer.unmount()) }
})

test('folded queue cannot promote a protected peer delivery or bypass an earlier hidden delivery', async () => {
  const first = queueItem('user', 'User request', 2)
  let calls = 0
  resetRoutes({ health: queueHealth(), snapshots: { chat: { queuedTurns: [asyncTurn(), first] } }, runQueuedNow: async () => { calls++; return true } })
  const { renderer } = await renderQueue()
  try {
    await act(async () => byID(renderer, 'queued-shelf-toggle')[0].props.onPress())
    assert.equal(byID(renderer, 'queued-send-now-incoming').length, 0)
    assert.equal(byID(renderer, 'queued-send-now-user').length, 0)
    const hidden = { ...asyncTurn(), purpose: 'secure_peer_handoff_delivery' }
    await act(async () => store.setState({ snapshots: { chat: { queuedTurns: [hidden, first] } } }))
    const button = byID(renderer, 'queued-send-now-user')[0]
    assert.equal(button.props.disabled, true)
    await act(async () => button.props.onPress())
    assert.equal(calls, 0)
  } finally { await act(async () => renderer.unmount()) }
})

test('the busy queue target owns repeat touches before the composer scroll can dismiss the keyboard', async () => {
  const row = queueItem('hold', 'Keep editing')
  const queue = [row]
  let posts = 0, release
  resetRoutes({ snapshots: { chat: { queuedTurns: queue } }, drafts: { chat: 'Keep this draft' },
    runQueuedNow: () => { posts++; return new Promise(done => { release = done }) } })
  const renderer = await render()
  try {
    const button = () => byID(renderer, 'queued-send-now-hold')[0]
    const ancestor = (node, check) => {
      for (let current = node.parent; current; current = current.parent) if (check(current)) return current
      throw new Error('Missing queue ancestor')
    }
    const touchFrame = () => ancestor(button(), view => view.type === 'View' && typeof view.props.onStartShouldSetResponder === 'function')
    const scroll = ancestor(button(), view => view.props.testID === 'composer-auxiliary-scroll')
    assert.equal(scroll.props.keyboardShouldPersistTaps, 'handled')
    assert.equal(touchFrame().props.onStartShouldSetResponder(), false, 'the ready Pressable gets the first tap')
    await act(async () => button().props.onPress())
    assert.ok(button().props.disabled)
    assert.equal(touchFrame().props.onStartShouldSetResponder(), true, 'the disabled repeat tap ends inside the button frame')
    assert.equal(touchFrame().props.accessible, false, 'only the actual button is exposed to accessibility')
    assert.equal(touchFrame().props.onResponderRelease, undefined, 'a captured repeat cannot post another mutation')
    await act(async () => {
      store.setState({ snapshots: { chat: { queuedTurns: [{ ...row, promoted: true }] } } })
      release(true)
    })
    assert.equal(button().props.accessibilityLabel, 'Starting…')
    assert.equal(touchFrame().props.onStartShouldSetResponder(), true)
    assert.equal(posts, 1)
    assert.equal(store.getState().drafts.chat, 'Keep this draft')
    assert.equal(fixture.keyboardDismisses, 0)
  } finally { await act(async () => renderer.unmount()) }
})

test('routine Stop is explained by one stable row caption through retry and provider promotion', async () => {
  const stopped = queueItem('a', 'Paused message', 0, { paused: true, pause_reason: 'stopped' })
  let release
  resetRoutes({ snapshots: { chat: { queuedTurns: [stopped] } },
    queuedRunStatus: { chat: { queued_id: 'a', reason: 'stopped', tone: 'info', message: 'Routine stop instructions' } },
    runQueuedNow: async () => {
      store.setState({ pendingQueuedRunIds: new Set(['a']), queuedRunStatus: {} })
      await new Promise(resolve => { release = resolve })
      return true
    } })
  const { renderer } = await renderQueue()
  try {
    const caption = text => renderer.root.findAllByType('Text').filter(node => node.children.includes(text) && node.props.numberOfLines === 1)
    assert.equal(byID(renderer, 'queued-run-status').length, 0)
    assert.equal(caption('Paused after Stop').length, 1)
    await act(async () => byID(renderer, 'queued-send-now-a')[0].props.onPress())
    assert.equal(byID(renderer, 'queued-run-status').length, 0)
    assert.equal(caption('Waiting for provider confirmation…').length, 1)
    await act(async () => {
      store.setState({ pendingQueuedRunIds: new Set(), snapshots: { chat: { queuedTurns: [{ ...stopped, promoted: true, paused: false, pause_reason: null }] } } })
      release()
    })
    assert.equal(caption('Waiting to start…').length, 1)
    assert.equal(byID(renderer, 'queued-run-status').length, 0)
  } finally { await act(async () => renderer.unmount()) }
})

test('retry keeps the action in place, retires the old alert and preserves a new refusal', async () => {
  const item = queueItem('a', 'Needs retry', 0, { paused: true, pause_reason: 'stopped' })
  const error = { queued_id: 'a', tone: 'error', message: 'Admission rejected' }
  let resolve
  resetRoutes({ snapshots: { chat: { queuedTurns: [item] } }, queuedRunStatus: { chat: error },
    runQueuedNow: async () => {
      store.setState({ queuedRunStatus: {}, pendingQueuedRunIds: new Set(['a']) })
      return new Promise(done => { resolve = done })
    } })
  const { renderer } = await renderQueue()
  try {
    const row = byID(renderer, 'queued-row-a')[0]
    const identifiers = row.findAll(node => typeof node.type === 'string' && node.props.testID).map(node => node.props.testID)
    assert.ok(identifiers.indexOf('queued-run-status') > identifiers.indexOf('queued-send-now-a'))
    byID(renderer, 'queued-run-status')[0].props.onLayout({ nativeEvent: { layout: { height: 76 } } })
    await act(async () => byID(renderer, 'queued-send-now-a')[0].props.onPress())
    assert.doesNotMatch(texts(renderer), /Admission rejected/)
    assert.equal(byID(renderer, 'queued-retry-space')[0].props.style.minHeight, 76, 'the tapped control stays in place')
    assert.equal(byID(renderer, 'queued-run-status').length, 0)
    await act(async () => {
      store.setState({ pendingQueuedRunIds: new Set(), queuedRunStatus: { chat: { queued_id: 'a', tone: 'info', message: 'Follow-up needs a goal update' } } })
      resolve(false)
    })
    assert.doesNotMatch(texts(renderer), /Admission rejected/)
    assert.match(texts(renderer), /Follow-up needs a goal update/)
    await act(async () => byID(renderer, 'queued-shelf-toggle')[0].props.onPress())
    assert.equal(byID(renderer, 'queued-row-a').length, 0)
    assert.match(texts(renderer), /Follow-up needs a goal update/)
    assert.equal(byID(renderer, 'queued-run-status').length, 1)
  } finally { await act(async () => renderer.unmount()) }
})

test('expanding the queue with a short keyboard viewport keeps the first action in the disclosure row', async () => {
  const first = queueItem('first', 'Adjust the search')
  const next = queueItem('next', 'Check the results', 1)
  resetRoutes({ snapshots: { chat: { queuedTurns: [first, next] } } })
  const { renderer } = await renderQueue({ shortViewport: true })
  try {
    await click(renderer, 'queued-shelf-toggle')
    const row = byID(renderer, 'queued-row-first')[0]
    const disclosure = row.findByProps({ testID: 'queued-shelf-toggle' })
    assert.equal(disclosure.props.accessibilityState.expanded, true)
    assert.equal(row.findAll(node => node.type === 'Pressable' && node.props.testID === 'queued-send-now-first').length, 1)
    assert.equal(byID(renderer, 'queued-shelf-toggle').length, 1)
    await click(renderer, 'queued-shelf-toggle')
    assert.equal(byID(renderer, 'queued-send-now-first').length, 1)
    assert.equal(byID(renderer, 'queued-send-now-next').length, 0)
  } finally { await act(async () => renderer.unmount()) }
})

for (const backend of ['codex', 'claude', 'gemini']) {
  test(backend + ' dictation previews locally and inserts at the selection without sending', async () => {
    reset({ sessions: [{ id: 'chat', backend }], drafts: { chat: 'Review XXX today' } })
    const renderer = await render()
    const button = id => byID(renderer, id)[0].props
    try {
      assert.equal(byID(renderer, 'chat-call').length, 0)
      await act(async () => button('chat-composer-input').onSelectionChange({ nativeEvent: { selection: { start: 7, end: 10 } } }))
      await act(async () => button('chat-dictate').onPress())
      const id = fixture.mic
      const emit = fixture.speech
      await act(async () => emit({ id, state: 'listening' }))
      assert.equal(button('chat-send').disabled, true)
      await act(async () => emit({ id, state: 'partial', text: 'the' }))
      assert.equal(byID(renderer, 'chat-voice-panel').length, 0)
      assert.equal(button('chat-composer-input').value, 'Review the today')
      await act(async () => emit({ id, state: 'partial', text: 'this' }))
      assert.equal(button('chat-composer-input').value, 'Review this today')
      assert.deepEqual(button('chat-composer-input').selection, { start: 11, end: 11 })
      assert.equal(store.getState().drafts.chat, 'Review XXX today')
      assert.equal(button('chat-send').disabled, false)
      await act(async () => button('chat-dictate-finish').onPress())
      assert.equal(fixture.stopped, id)
      await act(async () => emit({ id, state: 'final', text: 'the folder' }))
      assert.equal(store.getState().drafts.chat, 'Review the folder today')
      assert.equal(fixture.sends.length, 0)
      assert.equal(byID(renderer, 'chat-voice-panel').length, 0)
      await act(async () => emit({ id, state: 'final', text: 'late' }))
      assert.equal(store.getState().drafts.chat, 'Review the folder today')
    } finally { await act(async () => renderer.unmount()) }
  })
}

for (const outcome of ['confirm', 'cancel', 'send']) {
  test('inline dictation never opens the keyboard on ' + outcome, async () => {
    reset({ drafts: { chat: 'Review' } })
    const renderer = await render({ keyboardVisible: false })
    try {
      await click(renderer, 'chat-dictate')
      const id = fixture.mic, emit = fixture.speech
      await act(async () => emit({ id, state: 'listening' }))
      await act(async () => emit({ id, state: 'partial', text: 'the draft' }))
      assert.equal(byID(renderer, 'chat-composer-input')[0].props.value, 'Review the draft')
      assert.equal(byID(renderer, 'chat-voice-panel').length, 0)
      if (outcome === 'confirm') {
        await click(renderer, 'chat-dictate-finish')
        await act(async () => emit({ id, state: 'final', text: 'the changes' }))
      } else {
        await click(renderer, outcome === 'cancel' ? 'chat-voice-cancel' : 'chat-send')
      }
      // Wait through the scheduled native selection update after recognition.
      await act(async () => new Promise(resolve => requestAnimationFrame(resolve)))
      assert.equal(fixture.nativeFocuses, 0)
      assert.equal(fixture.nativeBlurs, 0)
      assert.equal(fixture.keyboardDismisses, 0)
      assert.equal(fixture.sends.length, outcome === 'send' ? 1 : 0)
      assert.equal(store.getState().drafts.chat,
        outcome === 'cancel' ? 'Review' : outcome === 'confirm' ? 'Review the changes' : 'Review the draft')
    } finally { await act(async () => renderer.unmount()) }
  })
}

test('a second dictation continues the accepted sentence without opening a keyboard', async () => {
  reset({ drafts: { chat: '' } })
  const renderer = await render({ keyboardVisible: false })
  try {
    for (const [phrase, expected] of [['Check landscape.', 'Check landscape.'], ['Try again.', 'Check landscape. Try again.']]) {
      await click(renderer, 'chat-dictate')
      const id = fixture.mic, emit = fixture.speech
      await act(async () => emit({ id, state: 'listening' }))
      await act(async () => emit({ id, state: 'partial', text: phrase }))
      assert.equal(byID(renderer, 'chat-composer-input')[0].props.value, expected)
      await click(renderer, 'chat-dictate-finish')
      await act(async () => emit({ id, state: 'final', text: phrase }))
      await act(async () => new Promise(resolve => requestAnimationFrame(resolve)))
      assert.equal(store.getState().drafts.chat, expected)
      assert.equal(fixture.nativeFocuses, 0)
      assert.equal(fixture.sends.length, 0)
    }
  } finally { await act(async () => renderer.unmount()) }
})

for (const action of ['edit', 'send']) {
  test('inline dictation accepts the visible draft exactly once on ' + action, async () => {
    reset({ drafts: { chat: 'Review' } })
    const renderer = await render()
    try {
      await click(renderer, 'chat-dictate')
      const id = fixture.mic, emit = fixture.speech
      await act(async () => emit({ id, state: 'listening' }))
      await act(async () => emit({ id, state: 'partial', text: 'the file' }))
      assert.equal(byID(renderer, 'chat-composer-input')[0].props.value, 'Review the file')
      if (action === 'send') await click(renderer, 'chat-send')
      else await type(renderer, 'Review the file!')
      assert.equal(fixture.cancelled, id)
      await act(async () => emit({ id, state: 'final', text: 'late recognition' }))
      assert.equal(store.getState().drafts.chat, action === 'send' ? 'Review the file' : 'Review the file!')
      assert.deepEqual(fixture.sends.map(args => args[3].admittedDraft), action === 'send' ? ['Review the file'] : [])
    } finally { await act(async () => renderer.unmount()) }
  })
}

test('the composer only reads account voices on request and rejects stale switches', async () => {
  const reads = [], writes = []
  const voices = [{id:'first',name:'First'}, {id:'second',name:'Second'}]
  const session = {id:'chat',backend:'codex',codex_thread_id:'thread'}
  reset({ sessions:[session], health: { ...health(), capabilities: { codex_voice_v1: { available: true, account_settings:true } } } })
  fixture.client.voiceSettings = async id => { reads.push(id); return { selected:'first', voices } }
  fixture.client.selectVoice = async (id, voice) => { writes.push([id,voice]); return { selected:voice, voices } }
  const renderer = await render()
  try {
    await click(renderer, 'chat-runtime-menu')
    assert.deepEqual(reads, [])
    await click(renderer, 'agent-picker-voice')
    assert.deepEqual(reads, ['chat'])
    assert.equal(byID(renderer, 'agent-voice-first')[0].props.accessibilityState.selected, true)
    await click(renderer, 'agent-voice-second')
    assert.deepEqual(writes, [['chat','second']])
    assert.equal(byID(renderer, 'agent-voice-second')[0].props.accessibilityState.selected, true)
    const stale = byID(renderer, 'agent-voice-first')[0].props.onPress
    await act(async () => store.setState({ sessions:[{ ...session, provider_account_id:'other' }] }))
    await act(async () => stale())
    assert.equal(writes.length, 1)
    assert.equal(fixture.sends.length, 0)
  } finally { await act(async () => renderer.unmount()) }
})

test('Gemini saves the chosen voice locally, and Live timings follow only the original call owner', async () => {
  const session = {id:'chat',backend:'gemini',provider_connection:'custom',provider_account_id:'personal',
    provider_connection_catalog:{configured:true,available:true,base_url:'https://generativelanguage.googleapis.com'}}
  reset({ sessions:[session], health:{...health(),capabilities:{gemini_voice_v1:{available:true}}} })
  const renderer = await render()
  try {
    await click(renderer, 'chat-runtime-menu')
    await click(renderer, 'agent-picker-voice')
    await click(renderer, 'agent-voice-Kore')
    await click(renderer, 'agent-picker-close')
    await click(renderer, 'chat-call')
    assert.equal(fixture.callProfile.voice, 'Kore')
    assert.equal(byID(renderer, 'chat-live-indicator').length, 1)
    await act(async () => {
      const clock = fixture.timing
      clock.ready(); clock.microphone(); clock.server(); clock.offer(); clock.sent(); clock.answered(); clock.finish()
    })
    await click(renderer, 'chat-call-end')
    await click(renderer, 'chat-runtime-menu')
    await click(renderer, 'agent-picker-timing')
    assert.match(texts(renderer), /Longest step/)
    await click(renderer, 'agent-picker-back')
    await act(async () => store.setState({ sessions:[{...session,provider_account_id:'work'}] }))
    assert.equal(byID(renderer, 'agent-picker-timing').length, 0)
    await click(renderer, 'agent-picker-voice')
    assert.equal(byID(renderer, 'agent-voice-Fola')[0].props.accessibilityState.selected, true)
    assert.equal(fixture.sends.length, 0)
  } finally { await act(async () => renderer.unmount()) }
})

test('a voice call survives foreground sync until the account changes', async () => {
  reset({ health: { ...health(), capabilities: { codex_voice_v1: { available: true, version: 1 } } } })
  const renderer = await render()
  try {
    await click(renderer, 'chat-call')
    const initialHealth = store.getState().health
    await act(async () => {
      fixture.appState?.('background')
      fixture.client.validationRevision++
      fixture.client.isValidated = false
      store.setState({ connected: false, connecting: true, health: null })
    })
    assert.equal(fixture.callEnds, 0)
    assert.equal(byID(renderer, 'chat-call-end').length, 1)
    await act(async () => {
      fixture.appState?.('active')
      fixture.client.isValidated = true
      store.setState({ connected: true, connecting: false, health: initialHealth })
    })
    assert.equal(fixture.callEnds, 0)
    assert.equal(byID(renderer, 'chat-call-end').length, 1)
    await act(async () => store.setState({ sessions: [{ id: 'chat', backend: 'codex', provider_account_id: 'other' }] }))
    assert.equal(fixture.callEnds, 1)
  } finally { await act(async () => renderer.unmount()) }
})

test('voice stays on its original chat across composer unmounts and returns with mute and captions intact', async () => {
  const sessions = [{ id: 'chat', title: 'Research', backend: 'codex' }, { id: 'other', title: 'Notes', backend: 'claude' }]
  reset({ sessions, health: { ...health(), capabilities: { codex_voice_v1: { available: true, version: 1 } } } })
  let renderer = await render()
  try {
    await click(renderer, 'chat-call')
    const update = fixture.callUpdate
    assert.equal(fixture.owner, 'chat')
    await act(async () => {
      store.setState({ selectedSessionId: 'other' })
      renderer.unmount()
    })
    const opened = []
    const page = visibleChat => React.createElement(React.Fragment, null,
      React.createElement(LiveVoiceBar, { visibleChat, openChat: id => opened.push(id) }),
      visibleChat && React.createElement(Composer, { key: visibleChat, sessionId: visibleChat, keyboardVisible: false, onSent() {}, onOpenMcp() {} }))
    await act(async () => { renderer = TestRenderer.create(page('other')) })
    await act(async () => update({ state: 'captions', captions: [{ id: '1', text: 'Private words', role: 'assistant', preview: '', final: true }] }))
    assert.ok(fixture.callCurrent())
    assert.match(texts(renderer), /Research/)
    assert.doesNotMatch(texts(renderer), /Private words/)
    assert.equal(byID(renderer, 'chat-call').length, 0)
    await click(renderer, 'voice-bar-mute')
    assert.deepEqual(fixture.callMutes, [true])
    await click(renderer, 'voice-bar-return')
    assert.deepEqual(opened, ['chat'])
    returnToVoiceChat(id => opened.push(id))
    assert.deepEqual(opened, ['chat', 'chat'])
    await act(async () => { store.setState({ selectedSessionId: 'chat' }); renderer.update(page('chat')) })
    assert.equal(byID(renderer, 'voice-bar').length, 0)
    assert.match(texts(renderer), /Private words/)
    assert.match(texts(renderer), /Muted/)
    await click(renderer, 'chat-call-mute')
    assert.deepEqual(fixture.callMutes, [true, false])
    await act(async () => renderer.update(page(null)))
    assert.equal(fixture.callEnds, 0)
    await click(renderer, 'voice-bar-end')
    returnToVoiceChat(id => opened.push(id))
    assert.deepEqual(opened, ['chat', 'chat'], 'a stale notification cannot reopen an ended call')
    assert.equal(fixture.callEnds, 1)
    assert.equal(byID(renderer, 'voice-bar').length, 0)
    await act(async () => update({ state: 'connected' }))
    assert.equal(byID(renderer, 'voice-bar').length, 0)
  } finally { await act(async () => renderer.unmount()) }
})

for (const reason of ['archive', 'delete', 'server', 'profile']) {
  test('a background voice call ends on ' + reason + ' after navigating away', async () => {
    reset({ health: { ...health(), capabilities: { codex_voice_v1: { available: true, version: 1 } } } })
    const renderer = await render()
    try {
      await click(renderer, 'chat-call')
      await act(async () => store.setState({ selectedSessionId: null }))
      assert.equal(fixture.callEnds, 0)
      await act(async () => {
        if (reason === 'archive') store.setState({ sessions: [{ ...store.getState().sessions[0], archived: true }] })
        if (reason === 'delete') store.setState({ sessions: [] })
        if (reason === 'server') store.setState({ health: { ...store.getState().health, server_identity: 'next' } })
        if (reason === 'profile') store.setState({ profileGeneration: 2 })
      })
      assert.equal(fixture.callEnds, 1)
      assert.equal(fixture.callCurrent(), false)
    } finally { await act(async () => renderer.unmount()) }
  })
}

for (const reason of ['server', 'account', 'chat', 'background', 'draft', 'cancel', 'denied']) {
  test('dictation preserves the draft and discards late speech after ' + reason, async () => {
    const session = { id: 'chat', backend: 'claude' }
    reset({ sessions: [session], drafts: { chat: 'Keep me' } })
    const renderer = await render()
    try {
      await act(async () => byID(renderer, 'chat-dictate')[0].props.onPress())
      const emit = fixture.speech
      const id = fixture.mic
      await act(async () => emit({ id, state: 'partial', text: 'not accepted' }))
      assert.equal(byID(renderer, 'chat-composer-input')[0].props.value, 'Keep me not accepted')
      await act(async () => {
        if (reason === 'server') store.setState({ profileGeneration: 2 })
        if (reason === 'account') store.setState({ sessions: [{ ...session, provider_account_id: 'another' }] })
        if (reason === 'chat') store.setState({ selectedSessionId: 'other' })
        if (reason === 'background') fixture.appState('background')
        if (reason === 'draft') store.setState({ drafts: { chat: 'Typed' } })
        if (reason === 'cancel') byID(renderer, 'chat-voice-cancel')[0].props.onPress()
        if (reason === 'denied') emit({ id, state: 'error', code: 'permission' })
      })
      assert.equal(fixture.cancelled, id)
      await act(async () => emit({ id, state: 'final', text: 'late recognition' }))
      assert.deepEqual(store.getState().drafts, { chat: reason === 'draft' ? 'Typed' : 'Keep me' })
      assert.equal(fixture.sends.length, 0)
    } finally { await act(async () => renderer.unmount()) }
  })
}
