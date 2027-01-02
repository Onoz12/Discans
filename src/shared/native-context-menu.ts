export type NativeContextMenuTarget =
  | { kind: 'scan-item'; path: string; scanId: string }
  | { kind: 'application'; appId: string }

export interface NativeContextMenuLabels {
  openLocation: string
  copyPath: string
  moveToDrive: string
  quarantine: string
  permanentlyDelete: string
  uninstall: string
  scanLeftovers: string
  confirmTitle: string
  quarantineMessage: string
  quarantineConfirm: string
  deleteMessage: string
  deleteConfirm: string
  cancel: string
}

export type NativeContextMenuAction =
  | 'open'
  | 'copy'
  | 'move-to-drive'
  | 'quarantine'
  | 'delete'
  | 'uninstall'
  | 'scan-leftovers'

export interface NativeContextMenuApi {
  show(
    target: NativeContextMenuTarget,
    labels: NativeContextMenuLabels
  ): Promise<NativeContextMenuAction | null>
  copyPath(target: NativeContextMenuTarget): Promise<void>
}

export type DiskStorageItemReference =
  | Extract<NativeContextMenuTarget, { kind: 'scan-item' }>
  | Extract<NativeContextMenuTarget, { kind: 'application' }>

export type RemoveCategoryItemAction = 'choose' | 'quarantine' | 'delete'
