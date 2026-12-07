export const evalTimings = ['context-ready', 'dom-ready', 'page-load', 'network-idle'] as const
export type EvalTiming = typeof evalTimings[number]
export const defaultEvalTiming: EvalTiming = 'dom-ready'

export const parseEvalTiming = (value: string): EvalTiming => {
  const timing = evalTimings.find(candidate => candidate === value)
  if (!timing) {
    throw new Error(`--eval-timing must be one of: ${evalTimings.join(', ')}.`)
  }
  return timing
}
