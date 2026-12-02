import type { Carrinho as EstadoCarrinho } from '../carrinho';
import { brl, num, unidade } from '../formato';
import { t } from '../i18n';
import { precos } from '../precos';
import { Imagem } from './comum';

interface Props {
  carrinho: EstadoCarrinho;
  aoContinuar: () => void;
  aoFechar: () => void;
  /** Totem da loja: sem entrega e pago no caixa. */
  noTotem?: boolean;
}

/** Linhas do carrinho: dados (nome, preço) do servidor e quantidade da tela (otimista). */
export function linhasDoCarrinho(carrinho: EstadoCarrinho) {
  return (carrinho.sessao?.itens ?? [])
    .map((i) => ({
      ...i,
      m2PorUnidade: i.m2 && i.quantidade ? i.m2 / i.quantidade : 0,
      quantidade: carrinho.quantidade(i.produtoId, i.variacaoId),
    }))
    .filter((i) => i.quantidade > 0);
}

export function subtotalDaTela(carrinho: EstadoCarrinho): number {
  return Math.round(linhasDoCarrinho(carrinho).reduce((s, i) => s + i.precoUnitario * i.quantidade, 0) * 100) / 100;
}

export function Carrinho({ carrinho, aoContinuar, aoFechar, noTotem = false }: Props) {
  const linhas = linhasDoCarrinho(carrinho);
  if (!linhas.length) {
    const atualizando = carrinho.pendente && carrinho.totalItens > 0;
    return (
      <div class="carrinho">
        <h2 id="carrinho-titulo">{t('Seu carrinho')}</h2>
        <p class="vazio">
          {atualizando ? (
            t('Atualizando o carrinho…')
          ) : (
            <>
              {t('Seu carrinho está vazio.')}
              <br />
              {t('Escolha os produtos no catálogo.')}
            </>
          )}
        </p>
        <button type="button" class="botao largo" onClick={aoFechar}>
          {t('Ver produtos')}
        </button>
      </div>
    );
  }
  const itens = linhas.reduce((s, i) => s + i.quantidade, 0);
  const comPreco = precos.visiveis();
  const subtotal = subtotalDaTela(carrinho);
  return (
    <div class="carrinho">
      <h2 id="carrinho-titulo">{t('Seu carrinho')}</h2>
      {linhas.map((i) => {
        const nome = i.variacaoNome ? `${i.nome} (${i.variacaoNome})` : i.nome;
        const m2 = i.m2PorUnidade ? ` · ${num(i.m2PorUnidade * i.quantidade)} m²` : '';
        return (
          <div class="item" key={`${i.produtoId}|${i.variacaoId ?? ''}`}>
            <div class="miniatura">
              <Imagem src={i.imagem} nome={i.nome} />
            </div>
            <div class="item-info">
              <strong>{i.nome}</strong>
              <small>
                {comPreco ? `${i.variacaoNome ? `${i.variacaoNome} · ` : ''}${brl(i.precoUnitario)}/${unidade(i.unidade, 1)}` : (i.variacaoNome ?? '')}
                {m2}
              </small>
              <div class="item-acoes">
                <div class="quantidade pequena">
                  <button type="button" aria-label={t('Diminuir {nome}', { nome })} onClick={() => carrinho.somar(i.produtoId, i.variacaoId, -1)}>
                    −
                  </button>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    aria-label={t('Quantidade de {nome}', { nome })}
                    value={i.quantidade}
                    onChange={(e) => carrinho.alterar(i.produtoId, i.variacaoId, Math.max(0, Math.floor(Number(e.currentTarget.value)) || 0))}
                  />
                  <button type="button" aria-label={t('Aumentar {nome}', { nome })} onClick={() => carrinho.somar(i.produtoId, i.variacaoId, 1)}>
                    +
                  </button>
                </div>
                {comPreco && <span class="item-preco">{brl(i.precoUnitario * i.quantidade)}</span>}
              </div>
              <button type="button" class="remover" onClick={() => carrinho.alterar(i.produtoId, i.variacaoId, 0)}>
                {t('Remover')}
              </button>
            </div>
          </div>
        );
      })}
      {comPreco ? (
        <div class="totais">
          <div>
            <span>{itens === 1 ? t('Subtotal ({n} item)', { n: itens }) : t('Subtotal ({n} itens)', { n: itens })}</span>
            <span>{brl(subtotal)}</span>
          </div>
          {!noTotem && (
            <div>
              <span>{t('Entrega')}</span>
              <span class="dica">{t('calculada no próximo passo')}</span>
            </div>
          )}
          <div class="total">
            <span>{t('Total')}</span>
            <span>{brl(subtotal)}</span>
          </div>
        </div>
      ) : (
        <div class="totais">
          <div class="total">
            <span>{t('Itens')}</span>
            <span>{itens}</span>
          </div>
        </div>
      )}
      <button type="button" class="botao primario largo" onClick={aoContinuar}>
        {t('Continuar')}
      </button>
      <p class="dica" style={{ textAlign: 'center' }}>
        {noTotem
          ? t('Nada é cobrado agora. Você paga no caixa da loja.')
          : comPreco
            ? t('Nada é cobrado agora. Um atendente confirma o pedido com você.')
            : t('O atendente envia os valores pela conversa.')}
      </p>
    </div>
  );
}
