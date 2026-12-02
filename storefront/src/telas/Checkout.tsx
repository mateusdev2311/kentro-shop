import { useEffect, useRef, useState } from 'preact/hooks';
import type { Api } from '../api';
import { ehErroDaApi } from '../api';
import type { EnderecoCep } from '../cep';
import { brl, cep as formatarCep, cpf as formatarCpf, cpfValido, telefone } from '../formato';
import { t, traduzirMensagemDaApi } from '../i18n';
import { precos } from '../precos';
import type { Abertura, CorpoFinalizar, CotacaoFrete, DadosEntrega, FormaPagamento, Sessao } from '../tipos';

interface Props {
  abertura: Abertura;
  sessao: Sessao;
  subtotal: number;
  api: Pick<Api, 'frete'>;
  buscarCep: (cep: string) => Promise<EnderecoCep | null>;
  aoEnviar: (corpo: CorpoFinalizar) => Promise<void>;
  aoVoltar: () => void;
}

type Tipo = 'entrega' | 'retirada';
type Campo = keyof DadosEntrega;

const formas = (): { forma: FormaPagamento; rotulo: string }[] => [
  { forma: 'dinheiro', rotulo: t('Dinheiro') },
  { forma: 'cartao', rotulo: t('Cartão') },
  { forma: 'pix', rotulo: t('PIX') },
];

/** "50", "50,00" ou "1.000,50" → número; vazio = 0; inválido = NaN. */
function lerValor(texto: string): number {
  const limpo = texto.trim().replace(/^R\$\s*/i, '');
  if (!limpo) return 0;
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(limpo)) return Number.NaN;
  // Com vírgula, ou só com pontos de milhar ("1.000"), o ponto separa milhar; senão, é o decimal ("50.5").
  const milhar = limpo.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(limpo);
  return Number(milhar ? limpo.replace(/\./g, '').replace(',', '.') : limpo);
}

export function Checkout({ abertura, sessao, subtotal, api, buscarCep, aoEnviar, aoVoltar }: Props) {
  const opcoes: Tipo[] = [];
  if (abertura.entrega.habilitada) opcoes.push('entrega');
  if (abertura.retirada.habilitada && abertura.retirada.lojas.length) opcoes.push('retirada');

  const [tipo, setTipo] = useState<Tipo | ''>(opcoes.length === 1 ? opcoes[0] : '');
  // Pré-cadastro: o endereço que a Kentro já tem do contato entra preenchido.
  const pre = sessao.cliente.endereco ?? {};
  const [dados, setDados] = useState<DadosEntrega>({
    // O nome do contato na Kentro é o do WhatsApp (apelido, emoji…): o cliente digita o nome de verdade.
    nome: '',
    telefone: telefone(sessao.cliente.telefone),
    cep: formatarCep(pre.cep ?? ''),
    estado: (pre.estado ?? '').toUpperCase(),
    cidade: pre.cidade ?? '',
    bairro: pre.bairro ?? '',
    rua: pre.rua ?? '',
    numero: pre.numero ?? '',
    complemento: pre.complemento ?? '',
    referencia: '',
  });
  const [lojaId, setLojaId] = useState('');
  const [observacoes, setObservacoes] = useState('');
  // Pedido criado na loja: a plataforma pede o e-mail do comprador (vem do cadastro da Kentro, quando há).
  // Pago ao receber (pedido direto no sistema da loja): no lugar do e-mail, a forma de pagamento.
  const pedidoNaLoja = !!abertura.pedidoNaLoja;
  const naEntrega = pedidoNaLoja && !!abertura.pagamentoNaEntrega;
  const pedeEmail = pedidoNaLoja && !naEntrega;
  const [email, setEmail] = useState(sessao.cliente.email ?? '');
  const [forma, setForma] = useState<FormaPagamento | ''>('');
  const [troco, setTroco] = useState('');
  // CPF na nota (cupom fiscal): opcional e nunca preenchido sozinho, o cliente decide.
  const [cpf, setCpf] = useState('');
  const aCombinar = abertura.frete.regra === 'a_combinar';
  const [frete, setFrete] = useState<CotacaoFrete | null>(aCombinar ? { titulo: t('Frete a combinar'), valor: null, prazo: abertura.frete.prazo } : null);
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const montado = useRef(true);
  useEffect(
    () => () => {
      montado.current = false;
    },
    [],
  );

  const mudar = (campo: Campo, valor: string) => setDados((d) => ({ ...d, [campo]: valor }));

  function cotar(digitos: string) {
    if (aCombinar) return;
    void api
      .frete(digitos)
      .then((f) => montado.current && setFrete(f))
      .catch(() => undefined);
  }

  // CEP vindo do pré-cadastro: cota o frete logo ao abrir.
  useEffect(() => {
    const digitos = dados.cep.replace(/\D/g, '');
    if (digitos.length === 8) cotar(digitos);
  }, []);

  const [escolhido, setEscolhido] = useState<number | null>(null);

  function usarEndereco(i: number) {
    const e = abertura.historico.enderecos[i];
    setEscolhido(i);
    setDados((d) => ({
      ...d,
      cep: formatarCep(e.cep),
      estado: e.estado.toUpperCase(),
      cidade: e.cidade,
      bairro: e.bairro,
      rua: e.rua,
      numero: e.numero,
      complemento: e.complemento,
      referencia: e.referencia,
    }));
    const digitos = e.cep.replace(/\D/g, '');
    if (digitos.length === 8) cotar(digitos);
  }

  function mudarCep(valor: string) {
    const formatado = formatarCep(valor);
    mudar('cep', formatado);
    const digitos = formatado.replace(/\D/g, '');
    if (digitos.length !== 8) return;
    // ViaCEP só preenche o que está vazio; falha = preenchimento manual.
    void buscarCep(digitos)
      .then((e) => {
        if (!e || !montado.current) return;
        setDados((d) => ({
          ...d,
          rua: d.rua || e.rua,
          bairro: d.bairro || e.bairro,
          cidade: d.cidade || e.cidade,
          estado: d.estado || e.estado,
        }));
      })
      .catch(() => undefined);
    cotar(digitos);
  }

  async function enviar() {
    setErro('');
    if (!tipo) return setErro(t('Escolha entrega ou retirada.'));
    if (tipo === 'retirada' && !lojaId) return setErro(t('Escolha a loja para retirada.'));
    if (pedeEmail && !/^\S+@\S+\.\S+$/.test(email.trim())) return setErro(t('Informe o seu e-mail para receber o pedido.'));
    if (naEntrega && !forma) return setErro(t('Escolha a forma de pagamento.'));
    const trocoPara = forma === 'dinheiro' ? lerValor(troco) : 0;
    if (Number.isNaN(trocoPara)) return setErro(t('Confira o valor do troco (ex.: 50 ou 100,00).'));
    if (trocoPara && trocoPara < subtotal + valorFrete) return setErro(t('O troco precisa ser para um valor igual ou maior que o total ({total}).', { total: brl(subtotal + valorFrete) }));
    const cpfDigitos = naEntrega ? cpf.replace(/\D/g, '') : '';
    if (cpfDigitos && !cpfValido(cpfDigitos)) return setErro(t('Confira o CPF ou deixe o campo em branco.'));
    const base: CorpoFinalizar = tipo === 'entrega' ? { tipo, entrega: dados, observacoes } : { tipo, lojaRetiradaId: lojaId, observacoes };
    const corpo: CorpoFinalizar = pedeEmail
      ? { ...base, email: email.trim() }
      : naEntrega && forma
        ? { ...base, pagamento: { forma, ...(trocoPara ? { trocoPara } : {}) }, ...(cpfDigitos ? { cpf: cpfDigitos } : {}) }
        : base;
    setEnviando(true);
    try {
      await aoEnviar(corpo);
    } catch (e) {
      if (montado.current) setErro(ehErroDaApi(e) ? traduzirMensagemDaApi(e.mensagem) : t('Não foi possível enviar. Tente de novo.'));
    } finally {
      if (montado.current) setEnviando(false);
    }
  }

  const valorFrete = tipo === 'entrega' ? (frete?.valor ?? 0) : 0;
  const comPreco = precos.visiveis();
  const campo = (id: Campo, rotulo: string, extra: Record<string, unknown> = {}) => (
    <>
      <label class="campo" for={`f-${id}`}>
        {rotulo}
      </label>
      <input class="entrada" id={`f-${id}`} value={dados[id]} onInput={(e) => mudar(id, e.currentTarget.value)} {...extra} />
    </>
  );

  return (
    <div class="carrinho">
      <button type="button" class="botao-texto voltar" onClick={aoVoltar}>
        ‹ {t('Voltar ao carrinho')}
      </button>
      <h2 id="carrinho-titulo">{t('Como você prefere receber?')}</h2>
      <div class={`opcoes${opcoes.length === 1 ? ' uma' : ''}`}>
        {opcoes.includes('entrega') && (
          <button type="button" class={`opcao${tipo === 'entrega' ? ' ativa' : ''}`} aria-pressed={tipo === 'entrega'} onClick={() => setTipo('entrega')}>
            <strong>{t('Entrega')}</strong>
            <small>{t('Levamos até você')}</small>
          </button>
        )}
        {opcoes.includes('retirada') && (
          <button type="button" class={`opcao${tipo === 'retirada' ? ' ativa' : ''}`} aria-pressed={tipo === 'retirada'} onClick={() => setTipo('retirada')}>
            <strong>{t('Retirada')}</strong>
            <small>{t('Em uma das lojas')}</small>
          </button>
        )}
      </div>

      {tipo === 'entrega' && abertura.historico.enderecos.length > 0 && (
        <div class="enderecos-salvos">
          <label class="campo">{t('Usar um endereço salvo')}</label>
          {abertura.historico.enderecos.map((e, i) => (
            <button type="button" key={i} class={`endereco-salvo${escolhido === i ? ' ativa' : ''}`} aria-pressed={escolhido === i} onClick={() => usarEndereco(i)}>
              <strong>
                {e.rua}
                {e.numero ? `, ${e.numero}` : ''}
              </strong>
              <small>{[e.bairro, e.cidade && `${e.cidade}/${e.estado}`, e.cep].filter(Boolean).join(' · ')}</small>
            </button>
          ))}
        </div>
      )}

      {tipo === 'entrega' && (
        <form onSubmit={(e) => e.preventDefault()} noValidate>
          {campo('nome', t('Nome completo'), { autocomplete: 'name', maxLength: 120 })}
          {campo('telefone', t('Telefone / WhatsApp'), { type: 'tel', autocomplete: 'tel', maxLength: 30 })}
          <div class="linha">
            <div>
              <label class="campo" for="f-cep">
                {t('CEP')}
              </label>
              <input
                class="entrada"
                id="f-cep"
                inputMode="numeric"
                autocomplete="postal-code"
                maxLength={9}
                value={dados.cep}
                onInput={(e) => mudarCep(e.currentTarget.value)}
              />
            </div>
            <div class="estreito">{campo('estado', t('UF'), { maxLength: 2, autocomplete: 'address-level1' })}</div>
          </div>
          {campo('cidade', t('Cidade'), { autocomplete: 'address-level2', maxLength: 80 })}
          {campo('bairro', t('Bairro'), { maxLength: 80 })}
          <div class="linha">
            <div>{campo('rua', t('Rua'), { autocomplete: 'address-line1', maxLength: 120 })}</div>
            <div class="estreito">{campo('numero', t('Número'), { maxLength: 20 })}</div>
          </div>
          {campo('complemento', t('Complemento (opcional)'), { autocomplete: 'address-line2', maxLength: 80 })}
          {campo('referencia', t('Ponto de referência (opcional)'), { maxLength: 160 })}
        </form>
      )}

      {tipo === 'retirada' &&
        abertura.retirada.lojas.map((l) => (
          <button type="button" key={l.id} class={`loja${lojaId === l.id ? ' ativa' : ''}`} aria-pressed={lojaId === l.id} onClick={() => setLojaId(l.id)}>
            <strong>{l.nome}</strong>
            <small>{l.endereco}</small>
            {l.horario && <small>{l.horario}</small>}
            {lojaId === l.id && l.orientacoes && <small style={{ marginTop: '6px' }}>{l.orientacoes}</small>}
          </button>
        ))}

      {tipo && (
        <>
          {naEntrega && (
            <>
              <label class="campo">{t('Como você vai pagar?')}</label>
              <div class="opcoes tres" role="group" aria-label={t('Forma de pagamento')}>
                {formas().map((f) => (
                  <button type="button" key={f.forma} class={`opcao${forma === f.forma ? ' ativa' : ''}`} aria-pressed={forma === f.forma} onClick={() => setForma(f.forma)}>
                    <strong>{f.rotulo}</strong>
                  </button>
                ))}
              </div>
              <small class="dica">{tipo === 'entrega' ? t('Você paga ao receber o pedido.') : t('Você paga na retirada.')}</small>
              {forma === 'dinheiro' && (
                <>
                  <label class="campo" for="f-troco">
                    {t('Troco para quanto? (opcional)')}
                  </label>
                  <input
                    class="entrada"
                    id="f-troco"
                    inputMode="decimal"
                    maxLength={12}
                    placeholder={t('Ex.: 100,00')}
                    value={troco}
                    onInput={(e) => setTroco(e.currentTarget.value)}
                  />
                </>
              )}
              <label class="campo" for="f-cpf">
                {t('CPF na nota (opcional)')}
              </label>
              <input
                class="entrada"
                id="f-cpf"
                inputMode="numeric"
                autoComplete="off"
                maxLength={14}
                placeholder="000.000.000-00"
                value={cpf}
                onInput={(e) => setCpf(formatarCpf(e.currentTarget.value))}
              />
              <small class="dica">{t('Para o seu CPF sair no cupom fiscal. Se não quiser, deixe em branco.')}</small>
            </>
          )}
          {pedeEmail && (
            <>
              <label class="campo" for="f-email">
                {t('E-mail')}
              </label>
              <input
                class="entrada"
                id="f-email"
                type="email"
                inputMode="email"
                autocomplete="email"
                maxLength={120}
                value={email}
                onInput={(e) => setEmail(e.currentTarget.value)}
              />
              <small class="dica">{t('A loja envia a confirmação do pedido e do pagamento para este e-mail.')}</small>
            </>
          )}
          <label class="campo" for="f-observacoes">
            {t('Observações (opcional)')}
          </label>
          <textarea
            class="entrada"
            id="f-observacoes"
            maxLength={500}
            placeholder={t('Ex.: preciso para sábado, tem escada…')}
            value={observacoes}
            onInput={(e) => setObservacoes(e.currentTarget.value)}
          />
          {comPreco && (
          <div class="totais">
            <div>
              <span>{t('Produtos')}</span>
              <span>{brl(subtotal)}</span>
            </div>
            {tipo === 'entrega' ? (
              <>
                <div>
                  <span>{frete?.titulo ?? t('Entrega')}</span>
                  <span>{!frete ? t('informe o CEP') : frete.valor === null ? t('a combinar') : frete.valor === 0 ? t('Grátis') : brl(frete.valor)}</span>
                </div>
                {frete?.prazo && (
                  <div class="dica">
                    <span>{frete.prazo}</span>
                  </div>
                )}
              </>
            ) : (
              <div>
                <span>{t('Retirada na loja')}</span>
                <span>{t('Grátis')}</span>
              </div>
            )}
            <div class="total">
              <span>{t('Total')}</span>
              <span>{brl(subtotal + valorFrete)}</span>
            </div>
          </div>
          )}
        </>
      )}
      {erro && (
        <div class="erro-form" role="alert">
          {erro}
        </div>
      )}
      {tipo && (
        <>
          <button type="button" class="botao primario largo" disabled={enviando} onClick={() => void enviar()}>
            {enviando
              ? t('Enviando…')
              : naEntrega
                ? t('Enviar pedido para a loja')
                : pedidoNaLoja
                  ? t('Fechar pedido e ir para o pagamento')
                  : comPreco
                    ? t('Enviar pedido para o atendente')
                    : t('Enviar pedido de orçamento')}
          </button>
          <p class="dica" style={{ textAlign: 'center' }}>
            {naEntrega
              ? t('O pedido vai direto para a loja. O atendente acompanha pelo WhatsApp.')
              : pedidoNaLoja
              ? t('Você paga no site da loja, com as formas de pagamento dela. O atendente acompanha pelo WhatsApp.')
              : comPreco
                ? t('O pagamento é combinado com o atendente pelo WhatsApp.')
                : t('O atendente envia os valores e o frete pela conversa.')}
          </p>
        </>
      )}
    </div>
  );
}
