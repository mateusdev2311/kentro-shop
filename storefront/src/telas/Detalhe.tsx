import { useEffect, useRef, useState } from 'preact/hooks';
import type { Api } from '../api';
import type { Carrinho } from '../carrinho';
import { adicionado, brl, caixasParaArea, num, quantidadeSugerida, unidade } from '../formato';
import { t } from '../i18n';
import { precos } from '../precos';
import type { Produto, Variacao } from '../tipos';
import { Imagem, PrecoDe, primeiraVariacao, produtoVendavel, vendavel } from './comum';

interface Props {
  produto: Produto;
  api: Pick<Api, 'produto'>;
  carrinho: Carrinho;
  aviso: (texto: string, erro?: boolean) => void;
  /** Fecha a folha do produto (volta para a vitrine). */
  fechar?: () => void;
}

const MAX = 999;
const limitar = (q: number) => Math.max(1, Math.min(MAX, Math.floor(q) || 1));

interface Sugestao {
  produto: Produto;
  variacao: Variacao | null;
}

export function Detalhe({ produto, api, carrinho, aviso, fechar }: Props) {
  const [variacao, setVariacao] = useState<Variacao | null>(() => primeiraVariacao(produto));
  const [quantidade, setQuantidade] = useState(1);
  const [area, setArea] = useState('');
  const [perda, setPerda] = useState(true);
  const [sugestoes, setSugestoes] = useState<Sugestao[]>([]);
  const compreJunto = useRef<HTMLDivElement>(null);

  // "Compre junto": até 4 SKUs, carregados ao vivo (preço e estoque atuais).
  useEffect(() => {
    let vivo = true;
    const skus = (produto.regras?.compreJunto ?? []).filter((s) => s && s !== produto.sku).slice(0, 4);
    if (!skus.length) return;
    void Promise.all(skus.map((sku) => api.produto(sku).catch(() => null))).then((lista) => {
      if (!vivo) return;
      setSugestoes(lista.filter((p): p is Produto => !!p && produtoVendavel(p)).map((p) => ({ produto: p, variacao: primeiraVariacao(p) })));
    });
    return () => {
      vivo = false;
    };
  }, [produto.id]);

  const fonte = variacao ?? produto;
  const podeComprar = vendavel(fonte);
  const m2PorUnidade = produto.regras?.m2PorUnidade ?? 0;
  const m2Total = m2PorUnidade ? quantidade * m2PorUnidade : 0;
  const deAntes = fonte.precoDe && fonte.precoDe > fonte.preco ? fonte.precoDe : 0;
  const jaNoCarrinho = carrinho.quantidade(produto.id, variacao?.id);
  const imagem = variacao?.imagem ?? produto.imagens[0];
  const comPreco = precos.visiveis();

  function calcular(novaArea: string, comPerda: boolean) {
    setArea(novaArea);
    setPerda(comPerda);
    const caixas = caixasParaArea(Number.parseFloat(novaArea.replace(',', '.')), m2PorUnidade, comPerda);
    if (caixas > 0) setQuantidade(limitar(caixas));
  }

  /**
   * Depois de adicionar: com "Compre junto", a folha fica aberta e rola até as sugestões (é a hora de levar o
   * rejunte com o piso); sem sugestões, volta para a vitrine, onde a barra do carrinho já mostra o total.
   */
  function adicionar() {
    if (!podeComprar) return;
    carrinho.alterar(produto.id, variacao?.id ?? null, jaNoCarrinho + quantidade);
    const texto = t('{quantidade} {unidade} {adicionado} ao carrinho', {
      quantidade,
      unidade: unidade(produto.unidade, quantidade),
      adicionado: adicionado(produto.unidade, quantidade),
    });
    if (sugestoes.length && compreJunto.current) {
      aviso(t('{texto}. Veja o que combina.', { texto }));
      compreJunto.current.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    } else {
      aviso(texto);
      fechar?.();
    }
  }

  function adicionarSugestao(s: Sugestao) {
    const q = quantidadeSugerida(m2Total, s.produto.regras?.rendimentoM2);
    const atual = carrinho.quantidade(s.produto.id, s.variacao?.id);
    carrinho.alterar(s.produto.id, s.variacao?.id ?? null, atual + q);
    aviso(t('{quantidade} {unidade} de {nome} no carrinho', { quantidade: q, unidade: unidade(s.produto.unidade, q), nome: s.produto.nome }));
  }

  return (
    <>
      <div class="detalhe">
        <div class="detalhe-imagem">
          <Imagem src={imagem} nome={produto.nome} carregarDepois={false} />
        </div>
        <div>
          <span class="sku">{t('Cód. {sku}', { sku: fonte.sku })}</span>
          <h2 id="produto-nome">{produto.nome}</h2>
          {comPreco ? (
            <div class="preco">
              {deAntes > 0 && <PrecoDe de={deAntes} por={fonte.preco} />}
              <div class="preco-por">
                {deAntes > 0 && <small>{t('por')} </small>}
                {brl(fonte.preco)}{' '}
                <small>
                  /{unidade(produto.unidade, 1)}
                  {m2PorUnidade ? ` · ${brl(fonte.preco / m2PorUnidade)}/m²` : ''}
                </small>
              </div>
            </div>
          ) : (
            <div class="sob-consulta">{t('Preço sob consulta · vendido por {unidade}', { unidade: unidade(produto.unidade, 1) })}</div>
          )}
          <Estoque disponivel={podeComprar} estoque={fonte.estoque} unidadeSigla={produto.unidade} />
          {produto.descricao && <p class="descricao">{produto.descricao}</p>}

          {produto.variacoes.length > 0 && (
            <>
              <label class="campo">
                {produto.atributosVariacao?.join(' / ') || t('Opção')}: {variacao?.nome}
              </label>
              <div class="variacoes" role="group" aria-label={t('Opções')}>
                {produto.variacoes.map((v) => (
                  <button
                    type="button"
                    key={v.id}
                    class={`variacao${v.id === variacao?.id ? ' ativa' : ''}${v.cores?.length ? '' : ' sem-amostra'}`}
                    aria-pressed={v.id === variacao?.id}
                    disabled={!vendavel(v)}
                    onClick={() => setVariacao(v)}
                  >
                    {v.cores?.length ? <span class="amostra" style={{ background: `linear-gradient(135deg, ${v.cores[0]}, ${v.cores[1] ?? v.cores[0]})` }} /> : null}
                    {v.nome}
                  </button>
                ))}
              </div>
            </>
          )}

          {m2PorUnidade > 0 && (
            <div class="calculadora">
              <strong>{t('Quantas {unidades} eu preciso?', { unidades: unidade(produto.unidade, 2) })}</strong>
              <div class="linha">
                <input
                  class="entrada"
                  type="text"
                  inputMode="decimal"
                  placeholder={t('Área em m²')}
                  aria-label={t('Área em m²')}
                  value={area}
                  onInput={(e) => calcular(e.currentTarget.value, perda)}
                />
                <label>
                  <input type="checkbox" checked={perda} onChange={(e) => calcular(area, e.currentTarget.checked)} /> {t('+10% de perda')}
                </label>
              </div>
              <small>
                {t('{quantidade} {unidade} cobrem {m2} m².', { quantidade, unidade: unidade(produto.unidade, quantidade), m2: num(m2Total) })}
              </small>
            </div>
          )}

          <div class="comprar">
            <div class="quantidade">
              <button type="button" aria-label={t('Diminuir')} onClick={() => setQuantidade((q) => limitar(q - 1))}>
                −
              </button>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX}
                aria-label={t('Quantidade')}
                value={quantidade}
                onChange={(e) => setQuantidade(limitar(Number(e.currentTarget.value)))}
              />
              <button type="button" aria-label={t('Aumentar')} onClick={() => setQuantidade((q) => limitar(q + 1))}>
                +
              </button>
            </div>
            <button type="button" class="botao primario" disabled={!podeComprar} onClick={adicionar}>
              {podeComprar ? t('Adicionar') : t('Indisponível')}
            </button>
          </div>
          {comPreco && (
            <div class="total-linha">
              {quantidade} {unidade(produto.unidade, quantidade)} = <strong>{brl(fonte.preco * quantidade)}</strong>
            </div>
          )}
          {jaNoCarrinho > 0 && (
            <div class="total-linha">
              {t('Você já tem')}{' '}
              <strong>
                {jaNoCarrinho} {unidade(produto.unidade, jaNoCarrinho)}
              </strong>{' '}
              {t('deste item no carrinho.')}
            </div>
          )}
        </div>
      </div>

      {sugestoes.length > 0 && (
        <div class="compre-junto" ref={compreJunto}>
          <h3>{t('Compre junto')}</h3>
          <p>{t('O que normalmente vai junto com este produto.')}</p>
          {sugestoes.map((s, i) => {
            const q = quantidadeSugerida(m2Total, s.produto.regras?.rendimentoM2);
            const preco = (s.variacao ?? s.produto).preco;
            const porMetragem = m2Total > 0 && !!s.produto.regras?.rendimentoM2;
            return (
              <div class="sugestao" key={s.produto.id}>
                <div class="miniatura">
                  <Imagem src={s.variacao?.imagem ?? s.produto.imagens[0]} nome={s.produto.nome} />
                </div>
                <div class="texto">
                  <strong>{s.produto.nome}</strong>
                  <small>
                    {porMetragem ? `${t('Para {m2} m²:', { m2: num(m2Total) })} ` : `${t('Sugestão:')} `}
                    {q} {unidade(s.produto.unidade, q)}
                  </small>
                  {s.produto.variacoes.length > 0 && (
                    <select
                      class="entrada"
                      aria-label={t('Opção de {nome}', { nome: s.produto.nome })}
                      value={s.variacao?.id}
                      onChange={(e) => {
                        const id = e.currentTarget.value;
                        setSugestoes((lista) => lista.map((x, j) => (j === i ? { ...x, variacao: x.produto.variacoes.find((v) => v.id === id) ?? null } : x)));
                      }}
                    >
                      {s.produto.variacoes.filter(vendavel).map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.nome}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <button type="button" class="botao" aria-label={t('Adicionar {nome}', { nome: s.produto.nome })} onClick={() => adicionarSugestao(s)}>
                  {comPreco ? `+ ${brl(preco)}` : t('+ Adicionar')}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function Estoque({ disponivel, estoque, unidadeSigla }: { disponivel: boolean; estoque: number | null; unidadeSigla: string }) {
  if (!disponivel) return <div class="estoque fora">{t('Indisponível no momento')}</div>;
  if (estoque !== null && estoque <= 10) {
    return (
      <div class="estoque baixo">
        {t('Últimas {quantidade} {unidade}', { quantidade: estoque, unidade: unidade(unidadeSigla, estoque) })}
      </div>
    );
  }
  return <div class="estoque">{t('Em estoque')}</div>;
}
