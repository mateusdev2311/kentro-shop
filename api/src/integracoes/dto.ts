import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsObject, IsOptional, IsString, Length, Min } from 'class-validator';

export class SalvarIntegracaoDto {
  @IsString()
  @Length(1, 40)
  plataforma!: string;

  @IsObject()
  credenciais!: Record<string, unknown>;
}

/** Unidade (filial) da loja: nome, atendentes e filas da Kentro dela e os campos da unidade (camposDeUnidade do conector). */
export class SalvarUnidadeDto {
  @IsString()
  @Length(1, 80)
  nome!: string;

  /** Ids de usuário da Kentro que atendem por esta unidade. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Min(1, { each: true })
  atendentes?: number[];

  @IsArray()
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Min(1, { each: true })
  filas!: number[];

  @IsOptional()
  @IsBoolean()
  padrao?: boolean;

  @IsObject()
  credenciais!: Record<string, unknown>;
}
