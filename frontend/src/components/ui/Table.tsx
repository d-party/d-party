/**
 * 表（`globals.css` の `.table-wrap`）。狭い画面では、1 行を縦に積む（`.table-stack`。2 列目からのセルに
 * 列名が付く）。枠はキーボードでも横に動かせるよう、名前付きの region にしてフォーカスを受ける。
 *
 * ```tsx
 * <Table label="保存する情報" headers={["項目", "内容"]} rows={[["表示名", "…"]]} />
 * ```
 */
export function Table({
  label,
  headers,
  rows,
  className,
}: {
  label: string;
  headers: string[];
  rows: React.ReactNode[][];
  className?: string;
}): React.JSX.Element {
  return (
    <div
      className="table-wrap table-stack"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table className={className}>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} data-label={j > 0 ? headers[j] : undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
