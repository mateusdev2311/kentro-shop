import { IsBoolean, IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';

/** Horas sem pagamento até cancelar o pedido do totem no ERP; 0 = não cancela. */
export const HORAS_CANCELAR = [0, 1, 2, 4, 8, 12, 24] as const;

/**
 * Como o totem imprime o comprovante. navegador = a impressora instalada no sistema (página de impressão);
 * usb, serial e bluetooth = direto na impressora térmica, em comandos ESC/POS, pelo Chrome do aparelho.
 */
export const MODOS_IMPRESSAO = ['nenhuma', 'navegador', 'usb', 'serial', 'bluetooth'] as const;
export type ModoImpressao = (typeof MODOS_IMPRESSAO)[number];
export const LARGURAS_PAPEL = [58, 80] as const;

/** O que a tela do totem precisa para imprimir sozinha ao finalizar. null = o totem não imprime. */
export interface ImpressaoTotem {
  modo: Exclude<ModoImpressao, 'nenhuma'>;
  papelMm: number;
}

export function impressaoDo(t: { impressora: string; papelMm: number }): ImpressaoTotem | null {
  const modo = MODOS_IMPRESSAO.find((m) => m === t.impressora);
  return modo && modo !== 'nenhuma' ? { modo, papelMm: t.papelMm === 58 ? 58 : 80 } : null;
}

export class CriarTotemDto {
  /** Para a loja reconhecer o aparelho (ex.: "Totem da entrada"). Vai no pedido do sistema da loja. */
  @IsString()
  @Length(1, 40)
  nome!: string;

  /** Uma das lojas de retirada da configuração: onde o cliente retira e paga. */
  @IsString()
  @MaxLength(100)
  lojaRetiradaId!: string;

  /** Loja com unidades (filiais): a unidade do totem (catálogo e pedidos dela). Vazio = a unidade padrão. */
  @IsOptional()
  @IsString()
  @MaxLength(36)
  unidadeId?: string;
}

export class AtualizarTotemDto {
  @IsOptional()
  @IsString()
  @Length(1, 40)
  nome?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  lojaRetiradaId?: string;

  /** Loja com unidades (filiais): a unidade do totem (catálogo e pedidos dela). Vazio = a unidade padrão. */
  @IsOptional()
  @IsString()
  @MaxLength(36)
  unidadeId?: string;

  @IsOptional()
  @IsBoolean()
  ativo?: boolean;

  @IsOptional()
  @IsIn(MODOS_IMPRESSAO, { message: 'Escolha como o totem imprime o comprovante.' })
  impressora?: ModoImpressao;

  @IsOptional()
  @IsIn(LARGURAS_PAPEL, { message: 'O papel da impressora térmica tem 58 ou 80 mm.' })
  papelMm?: number;

  @IsOptional()
  @IsIn(HORAS_CANCELAR, { message: 'Escolha em quantas horas cancelar o pedido não pago.' })
  cancelarSemPagamentoHoras?: number;
}
