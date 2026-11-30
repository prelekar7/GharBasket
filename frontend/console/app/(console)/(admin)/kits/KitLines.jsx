/**
 * The lines of a kit, one pack (M2 §3.6): each ingredient and how much of it, in the recipe's unit.
 * @param {{ lines: import("@/lib/kits.js").KitLine[] }} props
 */
export function KitLines({ lines }) {
  return (
    <table className="w-full max-w-[560px] text-left text-[15px] leading-[22px]">
      <caption className="sr-only">Ingredients in one pack</caption>
      <thead>
        <tr className="border-b border-line text-sm text-fg-secondary">
          <th scope="col" className="py-2 font-semibold">
            Ingredient
          </th>
          <th scope="col" className="py-2 text-right font-semibold">
            In one pack
          </th>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => (
          <tr key={line.product_id} className="border-b border-line last:border-0">
            <td className="py-2">{line.name}</td>
            <td className="py-2 text-right tabular-nums">{line.label}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
