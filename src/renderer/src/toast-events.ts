export type ToastKind = 'success' | 'error'

export interface ToastMessage {
  id: number
  message: string
  kind: ToastKind
}

const TOAST_EVENT = 'discans:toast'
let nextToastId = 0

export function announceToast(message: string, kind: ToastKind = 'success'): void {
  window.dispatchEvent(
    new CustomEvent<ToastMessage>(TOAST_EVENT, {
      detail: { id: ++nextToastId, message, kind }
    })
  )
}

export function subscribeToToasts(listener: (toast: ToastMessage) => void): () => void {
  const handleToast = (event: Event) => {
    listener((event as CustomEvent<ToastMessage>).detail)
  }
  window.addEventListener(TOAST_EVENT, handleToast)
  return () => window.removeEventListener(TOAST_EVENT, handleToast)
}
