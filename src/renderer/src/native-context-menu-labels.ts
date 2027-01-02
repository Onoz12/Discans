import type { NativeContextMenuLabels } from '../../shared/native-context-menu'
import { t } from './i18n'

export function getNativeContextMenuLabels(): NativeContextMenuLabels {
  return {
    openLocation: t('Dosya konumunu aç'),
    copyPath: t('Yolu kopyala'),
    moveToDrive: t('Başka sürücüye taşı…'),
    quarantine: t('Karantinaya al'),
    permanentlyDelete: t('Kalıcı sil'),
    uninstall: t('Kaldır'),
    scanLeftovers: t('Kalıntıları tara'),
    confirmTitle: t('Öğe kaldırma onayı'),
    quarantineMessage: t('Bu öğe geri alınabilir şekilde karantinaya taşınacak.'),
    quarantineConfirm: t('Karantinaya Al'),
    deleteMessage: t('Bu öğe kalıcı olarak silinecek. Bu işlem geri alınamaz.'),
    deleteConfirm: t('Kalıcı Olarak Sil'),
    cancel: t('Vazgeç')
  }
}

export async function showNativeContextMenu(
  target: import('../../shared/native-context-menu').NativeContextMenuTarget
) {
  const api = window.nativeContextMenu
  if (!api) throw new Error(t('Bağlam menüsü kullanılamıyor.'))
  return api.show(target, getNativeContextMenuLabels())
}
