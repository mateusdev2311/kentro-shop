import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { IDIOMAS, Idioma } from '../conectores/demonstracao/espanhol/aplicar';

export const MAX_PRODUTOS_CAMPANHA = 30;
const MENSAGEM_PRODUTOS = `Escolha de 1 a ${MAX_PRODUTOS_CAMPANHA} produtos.`;

export class CriarLinkCampanhaDto {
  @IsString() @Length(1, 60, { message: 'Dê um nome ao link (até 60 letras).' }) nome!: string;

  @IsArray()
  @ArrayMinSize(1, { message: MENSAGEM_PRODUTOS })
  @ArrayMaxSize(MAX_PRODUTOS_CAMPANHA, { message: MENSAGEM_PRODUTOS })
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  produtoIds!: string[];

  /** Idioma das telas do catálogo. Padrão: português. */
  @IsOptional() @IsIn(IDIOMAS) idioma?: Idioma;
}

export class AtualizarLinkCampanhaDto {
  @IsOptional() @IsString() @Length(1, 60, { message: 'Dê um nome ao link (até 60 letras).' }) nome?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: MENSAGEM_PRODUTOS })
  @ArrayMaxSize(MAX_PRODUTOS_CAMPANHA, { message: MENSAGEM_PRODUTOS })
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  produtoIds?: string[];

  @IsOptional() @IsIn(IDIOMAS) idioma?: Idioma;
  @IsOptional() @IsBoolean() ativo?: boolean;
}
