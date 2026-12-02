import { t } from '../i18n';

export const MENSAGEM_LINK_INVALIDO = 'Este link não está mais disponível. Peça um novo link no WhatsApp.';

/** Antes da abertura o idioma ainda não é conhecido: sai em português (o padrão). */
export function LinkInvalido({ mensagem, aoTentarDeNovo }: { mensagem?: string; aoTentarDeNovo?: () => void }) {
  return (
    <main class="tela-cheia">
      <h1>{aoTentarDeNovo ? t('Não foi possível abrir') : t('Link indisponível')}</h1>
      <p>{mensagem ?? t('Este link não está mais disponível. Peça um novo link no WhatsApp.')}</p>
      {aoTentarDeNovo && (
        <button type="button" class="botao primario" onClick={aoTentarDeNovo}>
          {t('Tentar de novo')}
        </button>
      )}
    </main>
  );
}
