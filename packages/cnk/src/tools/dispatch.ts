export {
  dispatch,
  _hasTerminalEmitted,
  _markTerminalEmitted,
  _terminalEmittedSizeForTests,
  _TERMINAL_EMITTED_CAP_FOR_TESTS,
  _unmarkTerminalEmittedForCancelRollback,
  _resetTerminalEmittedForTests,
  dispatchOutOfProcess,
  dispatchOutOfProcess as spawnRunnerForDispatch,
  type DispatchInput,
  type DispatchOutput,
  type SpawnRunnerOptions,
} from '../execution/dispatch.js'
