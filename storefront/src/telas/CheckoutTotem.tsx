import { useEffect, useRef, useState } from 'preact/hooks';
import { ehErroDaApi } from '../api';
import { brl, cpf as formatarCpf, cpfValido } from '../formato';
import type { Abertura, CorpoFinalizar, FormaPagamento } from '../tipos';

// Fechamento no totem: retirada na hora, na loja do totem, e pagamento no caixa. Só o nome (para chamar no
// caixa), a forma de pagamento e, se o cliente quiser, o CPF na nota.

interface Props {
  abertura: Abertura;
  subtotal: number;
  aoEnviar: (corpo: CorpoFinalizar) => Promise<void>;
  aoVoltar: () => void;
}

const FORMAS: { forma: FormaPagamento; rotulo: string }[] = [
  { forma: 'cartao', rotulo: 'Cartão' },
  { forma: 'pix', rotulo: 'PIX' },
  { forma: 'dinheiro', rotulo: 'Dinheiro' },
];

export function CheckoutTotem({ abertura, subtotal, aoEnviar, aoVoltar }: Props) {
  const loja = abertura.totem?.loja ?? null;
  const disponivel = !!abertura.totem?.disponivel && !!loja;
  const [nome, setNome] = useState('');
  const [forma, setForma] = useState<FormaPagamento | ''>('');
  const [cpf, setCpf] = useState('');
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const montado = useRef(true);
  useEffect(
    () => () => {
      montado.current = false;
    },
    [],
  );

  async function enviar() {
    setErro('');
    if (!nome.trim()) return setErro('Informe o seu nome para chamarmos você no caixa.');
    if (!forma) return setErro('Escolha como vai pagar no caixa.');
    const cpfDigitos = cpf.replace(/\D/g, '');
    if (cpfDigitos && !cpfValido(cpfDigitos)) return setErro('Confira o CPF ou deixe o campo em branco.');
    setEnviando(true);
    try {
      await aoEnviar({
        tipo: 'retirada',
        lojaRetiradaId: loja!.id,
        observacoes: '',
        nome: nome.trim(),
        pagamento: { forma },
        ...(cpfDigitos ? { cpf: cpfDigitos } : {}),
      });
    } catch (e) {
      if (montado.current) setErro(ehErroDaApi(e) ? e.mensagem : 'Não foi possível enviar. Tente de novo ou chame um atendente.');
    } finally {
      if (montado.current) setEnviando(false);
    }
  }

  return (
    <div class="carrinho">
      <button type="button" class="botao-texto voltar" onClick={aoVoltar}>
        ‹ Voltar ao carrinho
      </button>
      <h2 id="carrinho-titulo">Finalizar pedido</h2>
      {!disponivel ? (
        <div class="erro-form" role="alert">
          Este totem não está recebendo pedidos agora. Procure um atendente.
        </div>
      ) : (
        <>
          <div class="loja ativa totem-loja">
            <strong>Retire e pague no caixa</strong>
            <small>{loja!.nome}</small>
            {loja!.orientacoes && <small>{loja!.orientacoes}</small>}
          </div>

          <label class="campo" for="f-nome">
            Seu nome
          </label>
          <input
            class="entrada"
            id="f-nome"
            autocomplete="off"
            autocapitalize="words"
            maxLength={60}
            placeholder="Para chamarmos você no caixa"
            value={nome}
            onInput={(e) => setNome(e.currentTarget.value)}
          />

          <label class="campo">Como vai pagar no caixa?</label>
          <div class="opcoes tres" role="group" aria-label="Forma de pagamento">
            {FORMAS.map((f) => (
              <button type="button" key={f.forma} class={`opcao${forma === f.forma ? ' ativa' : ''}`} aria-pressed={forma === f.forma} onClick={() => setForma(f.forma)}>
                <strong>{f.rotulo}</strong>
              </button>
            ))}
          </div>

          <label class="campo" for="f-cpf">
            CPF na nota (opcional)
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

          <div class="totais">
            <div class="total">
              <span>Total a pagar no caixa</span>
              <span>{brl(subtotal)}</span>
            </div>
          </div>
        </>
      )}
      {erro && (
        <div class="erro-form" role="alert">
          {erro}
        </div>
      )}
      {disponivel && (
        <>
          <button type="button" class="botao primario largo" disabled={enviando} onClick={() => void enviar()}>
            {enviando ? 'Enviando…' : 'Enviar pedido'}
          </button>
          <p class="dica" style={{ textAlign: 'center' }}>
            O pedido vai direto para a loja. Você paga no caixa e retira os produtos.
          </p>
        </>
      )}
    </div>
  );
}
