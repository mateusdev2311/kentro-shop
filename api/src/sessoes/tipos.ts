import { LojaRetirada } from '../config-loja/config-loja.service';
import { DocumentoFiscal, PagamentoNaEntrega } from '../contratos/modelo';

export interface DadosEntrega {
  nome: string;
  telefone: string;
  cep: string;
  estado: string;
  cidade: string;
  bairro: string;
  rua: string;
  numero: string;
  complemento: string;
  referencia: string;
}

export type Checkout = (
  | { tipo: 'entrega'; entrega: DadosEntrega; observacoes: string }
  | { tipo: 'retirada'; loja: LojaRetirada; observacoes: string }
) & {
  /** Pedido que vai direto para o sistema da loja (pago ao receber): a forma que o cliente escolheu. */
  pagamento?: PagamentoNaEntrega;
  /** CPF na nota (cupom fiscal), só números; ausente = o cliente não quis se identificar. */
  cpf?: string;
};

export interface Totais {
  itens: number;
  subtotal: number;
  /** null = frete a combinar */
  frete: number | null;
  desconto: number;
  total: number;
}

export interface EnderecoContato {
  cep?: string;
  estado?: string;
  cidade?: string;
  bairro?: string;
  rua?: string;
  numero?: string;
  complemento?: string;
}

/** Dados do cliente. Além de nome e telefone, o pré-cadastro traz o que a Kentro já sabe do contato. */
export interface Cliente {
  nome: string;
  telefone: string;
  email?: string;
  documento?: string;
  endereco?: EnderecoContato;
}

export interface ItemPublico {
  produtoId: string;
  variacaoId: string | null;
  sku: string;
  nome: string;
  variacaoNome: string | null;
  imagem: string | null;
  unidade: string;
  precoUnitario: number;
  quantidade: number;
  subtotal: number;
  m2: number | null;
}

export interface EventoPublico {
  em: string;
  texto: string;
  autor: 'cliente' | 'atendente' | 'sistema' | 'ia';
}

export type StatusSessao = 'link_enviado' | 'navegando' | 'finalizado' | 'pedido_criado' | 'expirado';

/** O que o painel do atendente recebe. */
export interface SessaoCompleta {
  id: string;
  status: StatusSessao;
  url: string;
  cliente: Cliente;
  itens: ItemPublico[];
  totais: Totais;
  checkout: Checkout | null;
  eventos: EventoPublico[];
  resumo: string;
  abertaEm: string | null;
  finalizadaEm: string | null;
  expiraEm: string;
  /** Link com filtro (null = catálogo todo). */
  filtro: FiltroLink | null;
  restrito: boolean;
  /** null = segue a loja. */
  mostrarPrecos: boolean | null;
  /** Demonstração: ramo de loja do link (null = o padrão da loja). */
  nicho: string | null;
  /** Idioma do catálogo do link ("es" só no link de demonstração em espanhol). */
  idioma: 'pt' | 'es';
  /** Unidade (filial) do atendimento, na loja com unidades: catálogo e pedido dela. null = a padrão (ou sem unidades). */
  unidadeId: string | null;
  /** Pedido criado na loja ao finalizar (modo "criar pedido"); null = o atendente fecha a venda. */
  pedido: PedidoNaLoja | null;
  /** Outros links ainda válidos que gravam neste mesmo carrinho (cada um com a sua vitrine). */
  linksAnteriores: { url: string; filtro: FiltroLink | null; restrito: boolean }[];
}

export interface PedidoNaLoja {
  idExterno: string;
  numero: string;
  /** Link de pagamento (checkout da plataforma). */
  url?: string;
  status: string;
  /** A plataforma informa a situação depois (ex.: ERP): o painel atualiza e pode cancelar. */
  acompanhar?: boolean;
  /** Última situação lida (ex.: "Em separação"). */
  descricao?: string;
  cancelavel?: boolean;
  /** Pago na loja: o documento fiscal emitido no caixa (ex.: NFC-e). */
  pago?: DocumentoFiscal;
  atualizadoEm?: string;
  /** Loja com unidades (filiais): a unidade em que o pedido foi criado (situação e cancelamento vão para ela). */
  unidadeId?: string;
}

export interface FiltroLink {
  categoriaId?: string;
  busca?: string;
  produtoIds?: string[];
}

/** O que o catálogo do cliente recebe (sem a atividade e sem o resumo do atendente). */
export type SessaoPublica = Omit<SessaoCompleta, 'eventos' | 'resumo' | 'linksAnteriores' | 'unidadeId'>;
