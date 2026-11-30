import { IsBoolean, IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';

/** Horas sem pagamento até cancelar o pedido do totem no ERP; 0 = não cancela. */
export const HORAS_CANCELAR = [0, 1, 2, 4, 8, 12, 24] as const;

export class CriarTotemDto {
  /** Para a loja reconhecer o aparelho (ex.: "Totem da entrada"). Vai no pedido do sistema da loja. */
  @IsString()
  @Length(1, 40)
  nome!: string;

  /** Uma das lojas de retirada da configuração: onde o cliente retira e paga. */
  @IsString()
  @MaxLength(100)
  lojaRetiradaId!: string;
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

  @IsOptional()
  @IsBoolean()
  ativo?: boolean;

  @IsOptional()
  @IsBoolean()
  imprimirComprovante?: boolean;

  @IsOptional()
  @IsIn(HORAS_CANCELAR, { message: 'Escolha em quantas horas cancelar o pedido não pago.' })
  cancelarSemPagamentoHoras?: number;
}
