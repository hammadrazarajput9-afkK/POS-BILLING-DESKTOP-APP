import { InventoryItem } from '../types';

export interface InventoryItemValuation {
  qty: number;
  costValue: number;
  retailValue: number;
}

/**
 * Computes stock units, cost valuation, and retail valuation for an inventory item,
 * honoring variant-level qty/costPrice/salePrice overrides when variants hold stock.
 */
export function getInventoryItemValuation(item: InventoryItem): InventoryItemValuation {
  if (!item || item.status === 'ARCHIVED') {
    return { qty: 0, costValue: 0, retailValue: 0 };
  }

  const fallbackCost = Math.max(0, Number(item.costPrice) || 0);
  const fallbackSale = Math.max(0, Number(item.salePrice) || 0);
  const itemQty = Math.max(0, Number(item.qty) || 0);

  if (item.variants && item.variants.length > 0) {
    const varQtySum = item.variants.reduce((sum, v) => sum + Math.max(0, Number(v.qty) || 0), 0);
    if (varQtySum > 0) {
      let costValue = 0;
      let retailValue = 0;
      item.variants.forEach(v => {
        const vQty = Math.max(0, Number(v.qty) || 0);
        if (vQty <= 0) return;
        const vCost =
          v.costPrice !== '' && v.costPrice !== undefined && Number(v.costPrice) > 0
            ? Number(v.costPrice)
            : fallbackCost;
        const vSale =
          v.salePrice !== '' && v.salePrice !== undefined && Number(v.salePrice) > 0
            ? Number(v.salePrice)
            : fallbackSale;
        costValue += vCost * vQty;
        retailValue += vSale * vQty;
      });
      return {
        qty: itemQty > 0 ? itemQty : varQtySum,
        costValue,
        retailValue,
      };
    }
  }

  return {
    qty: itemQty,
    costValue: fallbackCost * itemQty,
    retailValue: fallbackSale * itemQty,
  };
}
