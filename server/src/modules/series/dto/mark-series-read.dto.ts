import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

import { SERIES_INDEX_MAX_LENGTH, SERIES_INDEX_PATTERN, SERIES_UNIT_CLASSES, type SeriesUnitClass } from '@bookorbit/types';

export class MarkSeriesReadDto {
  /** Marks only the books numbered at or below this index in the series; omitted marks every book. */
  @IsOptional()
  @IsString()
  @MaxLength(SERIES_INDEX_MAX_LENGTH)
  @Matches(SERIES_INDEX_PATTERN)
  upToIndex?: string;

  /** Marks only volumes or only chapters, since a series can number both from 1; omitted marks both. */
  @IsOptional()
  @IsIn(SERIES_UNIT_CLASSES)
  unit?: SeriesUnitClass;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  libraryId?: number;
}
