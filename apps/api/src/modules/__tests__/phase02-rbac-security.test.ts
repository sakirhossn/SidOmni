import { BadRequestException } from '@nestjs/common';
import AdmZip from 'adm-zip';
import { describe, expect, it } from 'vitest';
import { parseCsvRecords, validateXlsxZipArchive } from '../../modules/imports/imports.service';

describe('Phase 02.1 import security, AdmZip bounds & header validation', () => {
  it('rejects malformed ZIP archives', async () => {
    await expect(validateXlsxZipArchive(Buffer.from('not-a-zip-archive'))).rejects.toThrow(
      BadRequestException,
    );
  });

  it('rejects XLSX archives containing vbaProject.bin macros', async () => {
    const zip = new AdmZip();
    zip.addFile('xl/vbaProject.bin', Buffer.from('macro-payload'));
    await expect(validateXlsxZipArchive(zip.toBuffer())).rejects.toThrow(BadRequestException);
  });

  it('rejects XLSX archives exceeding entry limit (> 100 entries)', async () => {
    const zip = new AdmZip();
    for (let i = 0; i < 105; i++) {
      zip.addFile(`xl/entry-${String(i)}.xml`, Buffer.from('<a/>'));
    }
    await expect(validateXlsxZipArchive(zip.toBuffer())).rejects.toThrow(BadRequestException);
  });

  it('parses RFC 4180 CSV records and rejects duplicate headers', () => {
    const records = parseCsvRecords('master_sku,name\r\n"SKU-1","Cotton, Tee"\r\n');
    expect(records).toEqual([{ master_sku: 'SKU-1', name: 'Cotton, Tee' }]);

    expect(() => {
      parseCsvRecords('master_sku,master_sku\nA,B\n');
    }).toThrow(BadRequestException);
  });
});
