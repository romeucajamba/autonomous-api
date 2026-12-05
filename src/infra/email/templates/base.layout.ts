export interface EmailTemplateOutput {
  subject: string;
  html: string;
  text: string;
  tags: string[];
}

export interface BaseLayoutOptions {
  preheader: string;
  badgeText: string;
  accentColor: string;
  accentSoftBg: string;
  accentBorderColor: string;
  title: string;
  subtitle?: string;
  contentHtml: string;
  footerNote?: string;
}

export function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatFirstName(name?: string | null): string | null {
  const clean = name?.trim();
  if (!clean) return null;
  return clean.split(/\s+/)[0] || null;
}

export function formatAoa(amount: number | string): string {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) return `${amount} AOA`;
  return `${numeric.toLocaleString('pt-AO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} AOA`;
}

export function renderKeyValueTable(rows: Array<{ label: string; value: string; highlight?: boolean }>): string {
  const rowsHtml = rows
    .filter((r) => r.value !== undefined && r.value !== null && String(r.value).trim() !== '')
    .map(
      (row) => `
      <tr>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;color:#64748b;font-size:13px;font-weight:500;width:44%;">
          ${escapeHtml(row.label)}
        </td>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;color:${row.highlight ? '#0f172a' : '#1e293b'};font-size:${row.highlight ? '15px' : '14px'};font-weight:${row.highlight ? '700' : '600'};text-align:right;font-family:${row.highlight ? 'monospace' : 'inherit'};">
          ${escapeHtml(row.value)}
        </td>
      </tr>`,
    )
    .join('');

  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:20px 0;border:1px solid #e2e8f0;border-radius:10px;border-collapse:separate;overflow:hidden;background:#f8fafc;">
      <tbody>${rowsHtml}</tbody>
    </table>`;
}

export function renderOtpBox(
  code: string,
  accentColor: string,
  accentSoftBg: string,
  accentBorderColor: string,
  expiresLabel: string,
): string {
  return `
    <div style="margin:24px 0;padding:22px 18px;background:${accentSoftBg};border:1px dashed ${accentBorderColor};border-radius:12px;text-align:center;">
      <div style="font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:${accentColor};margin-bottom:10px;">
        Código de Verificação
      </div>
      <div style="display:inline-block;padding:12px 28px;background:#0f172a;color:#ffffff;font-size:32px;font-weight:800;letter-spacing:8px;border-radius:10px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;">
        ${escapeHtml(code)}
      </div>
      <div style="margin-top:10px;font-size:12px;color:#475569;">
        ${escapeHtml(expiresLabel)}
      </div>
    </div>`;
}

export function renderBaseEmailLayout(options: BaseLayoutOptions): string {
  const year = new Date().getFullYear();

  return `<!DOCTYPE html>
<html lang="pt">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(options.title)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
      ${escapeHtml(options.preheader)}
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f1f5f9;padding:28px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:14px;border:1px solid #e2e8f0;overflow:hidden;box-shadow:0 4px 14px rgba(15,23,42,0.06);">
            <!-- Top Accent Bar -->
            <tr>
              <td style="height:5px;background:${options.accentColor};font-size:0;line-height:0;">&nbsp;</td>
            </tr>
            <!-- Header -->
            <tr>
              <td style="background:#0f172a;padding:22px 30px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  <tr>
                    <td>
                      <span style="color:#ffffff;font-size:21px;font-weight:800;letter-spacing:-0.4px;">Autonomous</span>
                      <span style="display:block;color:#94a3b8;font-size:11px;margin-top:2px;">Serviços Profissionais sob Demanda • Angola</span>
                    </td>
                    <td align="right">
                      <span style="display:inline-block;padding:5px 12px;border-radius:999px;background:${options.accentSoftBg};color:${options.accentColor};font-size:11px;font-weight:700;letter-spacing:0.4px;text-transform:uppercase;">
                        ${escapeHtml(options.badgeText)}
                      </span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <!-- Title Banner -->
            <tr>
              <td style="padding:28px 30px 8px;">
                <h1 style="margin:0;color:#0f172a;font-size:22px;font-weight:700;line-height:1.3;">
                  ${escapeHtml(options.title)}
                </h1>
                ${
                  options.subtitle
                    ? `<p style="margin:8px 0 0;color:#64748b;font-size:14px;line-height:1.5;">${escapeHtml(options.subtitle)}</p>`
                    : ''
                }
              </td>
            </tr>
            <!-- Body -->
            <tr>
              <td style="padding:16px 30px 28px;color:#334155;font-size:15px;line-height:1.65;">
                ${options.contentHtml}
                ${
                  options.footerNote
                    ? `<div style="margin-top:22px;padding:14px 16px;background:#f8fafc;border-left:3px solid ${options.accentColor};border-radius:6px;color:#475569;font-size:13px;line-height:1.5;">
                        ${escapeHtml(options.footerNote)}
                      </div>`
                    : ''
                }
              </td>
            </tr>
            <!-- Footer -->
            <tr>
              <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:18px 30px;text-align:center;">
                <p style="margin:0;color:#64748b;font-size:12px;line-height:1.6;">
                  © ${year} <strong>Autonomous</strong>. Todos os direitos reservados.<br />
                  Este é um email transacional automático enviado via Brevo.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
