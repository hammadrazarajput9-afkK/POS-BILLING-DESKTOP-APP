import { useState, Dispatch, SetStateAction } from 'react';
import { AppData, KhataCustomer, ActivityLog } from '../types';
import {
  saveKhataCustomerToFirestore,
  deleteKhataCustomerFromFirestore,
  saveRootConfigToFirestore,
  addTombstonesToMap,
  removeTombstoneFromMap,
} from '../utils/storage';
import { hasPermission } from '../utils/permissions';
import { generateEntityId } from '../utils/id';

interface UseKhataProps {
  data: AppData;
  setData: Dispatch<SetStateAction<AppData>>;
  logActivity: (
    category: ActivityLog['category'],
    title: string,
    details: string,
    type?: ActivityLog['type'],
    relatedRecordId?: string,
    beforeValue?: string,
    afterValue?: string
  ) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
}

export function useKhata({ data, setData, logActivity, showToast }: UseKhataProps) {
  const [addKhataModalOpen, setAddKhataModalOpen] = useState(false);
  const [settleKhataModalOpen, setSettleKhataModalOpen] = useState(false);
  const [settleCustomer, setSettleCustomer] = useState<KhataCustomer | null>(null);
  const [selectedKhataCustomerId, setSelectedKhataCustomerId] = useState<string | null>(null);

  /**
   * Save or Add New Customer to Khata Ledger
   */
  const handleSaveKhataCustomer = (customerData: {
    id?: string;
    name: string;
    phone: string;
    phone2?: string;
    address?: string;
    lat?: number;
    lng?: number;
    placeId?: string;
    mapUrl?: string;
    image?: string;
    customerType?: 'retail' | 'retailer' | 'wholesaler';
    shopName?: string;
    city?: string;
    ntnNumber?: string;
    cnic?: string;
    creditLimit?: number;
    dueDate?: string;
    guarantorName?: string;
    guarantorPhone?: string;
    notes?: string;
    openingBalance?: number;
    initialBalanceType?: 'payable' | 'receivable';
  }) => {
    if (!hasPermission(data.currentRole || 'admin', 'canManageKhata', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Khata ledger operations are restricted by Admin', 'error');
      return;
    }

    const {
      id,
      name,
      phone,
      phone2,
      address,
      lat,
      lng,
      placeId,
      mapUrl,
      image,
      customerType,
      shopName,
      city,
      ntnNumber,
      cnic,
      creditLimit,
      dueDate,
      guarantorName,
      guarantorPhone,
      notes,
      openingBalance = 0,
      initialBalanceType = 'receivable',
    } = customerData;

    const actualOpeningBalance =
      initialBalanceType === 'payable' ? -Math.abs(openingBalance) : Math.abs(openingBalance);
    const now = new Date().toISOString();

    if (id) {
      // Editing existing customer
      const existingCust = data.khata.find(c => c.id === id);
      if (!existingCust) return;

      const updatedCustomer: KhataCustomer = {
        ...existingCust,
        name: name.trim(),
        phone: phone.trim(),
        phone2: phone2?.trim() || undefined,
        address: address?.trim() || undefined,
        lat: typeof lat === 'number' && Number.isFinite(lat) ? lat : undefined,
        lng: typeof lng === 'number' && Number.isFinite(lng) ? lng : undefined,
        placeId: placeId?.trim() || undefined,
        mapUrl: mapUrl?.trim() || undefined,
        image: image === '' ? undefined : image || existingCust.image,
        customerType: customerType || existingCust.customerType || 'retail',
        shopName: shopName?.trim() || undefined,
        city: city?.trim() || undefined,
        ntnNumber: ntnNumber?.trim() || undefined,
        cnic: cnic?.trim() || undefined,
        creditLimit: typeof creditLimit === 'number' && creditLimit > 0 ? creditLimit : undefined,
        dueDate: dueDate?.trim() || undefined,
        guarantorName: guarantorName?.trim() || undefined,
        guarantorPhone: guarantorPhone?.trim() || undefined,
        notes: notes?.trim() || undefined,
        lastUpdated: now,
        updatedAt: now,
      };

      setData(prev => ({
        ...prev,
        lastModified: now,
        khata: prev.khata.map(c => (c.id === id ? updatedCustomer : c)),
      }));

      saveKhataCustomerToFirestore(updatedCustomer).catch(err => {
        console.warn('Firestore Khata update warning:', err);
      });

      logActivity('Khata', `Updated Customer Account: ${name}`, `Phone: ${phone}`, 'update', id);
      showToast(`Customer account for "${name}" updated`, 'success');
    } else {
      // Adding new customer
      const newCustomerId = generateEntityId('KHT');

      const newCustomer: KhataCustomer = {
        id: newCustomerId,
        name: name.trim(),
        phone: phone.trim(),
        phone2: phone2?.trim() || undefined,
        address: address?.trim() || undefined,
        lat: typeof lat === 'number' && Number.isFinite(lat) ? lat : undefined,
        lng: typeof lng === 'number' && Number.isFinite(lng) ? lng : undefined,
        placeId: placeId?.trim() || undefined,
        mapUrl: mapUrl?.trim() || undefined,
        image: image || undefined,
        customerType: customerType || 'retail',
        shopName: shopName?.trim() || undefined,
        city: city?.trim() || undefined,
        ntnNumber: ntnNumber?.trim() || undefined,
        cnic: cnic?.trim() || undefined,
        creditLimit: typeof creditLimit === 'number' && creditLimit > 0 ? creditLimit : undefined,
        dueDate: dueDate?.trim() || undefined,
        guarantorName: guarantorName?.trim() || undefined,
        guarantorPhone: guarantorPhone?.trim() || undefined,
        notes: notes?.trim() || undefined,
        balance: actualOpeningBalance,
        lastUpdated: now,
        updatedAt: now,
        history:
          actualOpeningBalance !== 0
            ? [
                {
                  id: generateEntityId('TX'),
                  date: now,
                  type: actualOpeningBalance > 0 ? 'credit' : 'debit',
                  amount: Math.abs(actualOpeningBalance),
                  entrySource: 'manual' as const,
                  note: `Opening Balance (${initialBalanceType === 'payable' ? 'Payable / Advance' : 'Receivable / Due'})`,
                },
              ]
            : [],
      };

      setData(prev => {
        const cleanedTomb = removeTombstoneFromMap(
          prev.deletedIds,
          'khata',
          newCustomerId,
          prev.deletedInventoryIds
        );
        return {
          ...prev,
          lastModified: now,
          khata: [newCustomer, ...prev.khata],
          deletedIds: cleanedTomb.deletedIds,
          deletedInventoryIds: cleanedTomb.deletedInventoryIds,
        };
      });

      saveKhataCustomerToFirestore(newCustomer).catch(err => {
        console.warn('Firestore Khata create warning:', err);
      });

      logActivity(
        'Khata',
        `Created Customer Account: ${newCustomer.name}`,
        `Initial Balance: ${data.settings.currency} ${actualOpeningBalance}`,
        'create',
        newCustomer.id
      );

      showToast(`Account created for ${newCustomer.name}`, 'success');
      setSelectedKhataCustomerId(newCustomer.id);
    }
  };

  /**
   * Settle customer debt with full/partial payment
   */
  const handleSettleKhataBalance = (
    customerId: string,
    amount: number,
    paymentMethod: string,
    accountId?: string,
    note?: string
  ) => {
    if (!hasPermission(data.currentRole || 'admin', 'canManageKhata', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Khata ledger operations are restricted by Admin', 'error');
      return;
    }
    const existingCust = data.khata.find(c => c.id === customerId);
    if (!existingCust) return;

    const now = new Date().toISOString();
    const newTx = {
      id: generateEntityId('TX'),
      date: now,
      type: 'payment' as const,
      amount,
      paymentMethod,
      accountId,
      entrySource: 'manual' as const,
      note: note || `Payment of ${data.settings.currency} ${amount.toLocaleString()} received via ${paymentMethod}`,
    };

    const updatedCustomer: KhataCustomer = {
      ...existingCust,
      balance: existingCust.balance - amount,
      lastUpdated: now,
      updatedAt: now,
      history: [newTx, ...existingCust.history],
    };

    setData(prev => ({
      ...prev,
      lastModified: now,
      khata: prev.khata.map(c => (c.id === customerId ? updatedCustomer : c)),
    }));

    saveKhataCustomerToFirestore(updatedCustomer).catch(err => {
      console.warn('Firestore Khata settlement warning:', err);
    });

    logActivity(
      'Khata',
      `Payment Received: ${existingCust.name || 'Customer'}`,
      `Amount: ${data.settings.currency} ${amount.toLocaleString()} via ${paymentMethod}`,
      'payment',
      customerId
    );

    showToast(`Payment of ${data.settings.currency} ${amount.toLocaleString()} recorded!`, 'success');
  };

  /**
   * Add custom transaction (debit or credit) to customer ledger
   */
  const handleUpdateKhataBalance = (
    customerId: string,
    type: 'credit' | 'payment',
    amount: number,
    paymentMethod?: string,
    accountId?: string,
    note?: string,
    receiptImage?: string,
    customDate?: string
  ) => {
    if (!hasPermission(data.currentRole || 'admin', 'canManageKhata', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Khata ledger operations are restricted by Admin', 'error');
      return;
    }
    const existingCust = data.khata.find(c => c.id === customerId);
    if (!existingCust) return;

    const now = new Date().toISOString();
    const txDate = customDate || now;
    const newTx = {
      id: generateEntityId('TX'),
      date: txDate,
      type,
      amount,
      paymentMethod,
      accountId,
      entrySource: 'manual' as const,
      note: note || (type === 'credit' ? 'Credit balance added' : 'Payment received'),
      receiptImage: receiptImage || undefined,
    };

    const nextHistory = [newTx, ...existingCust.history];
    const recalculatedBalance = nextHistory.reduce((acc, t) => {
      return t.type === 'credit' ? acc + t.amount : acc - t.amount;
    }, 0);

    const updatedCustomer: KhataCustomer = {
      ...existingCust,
      balance: recalculatedBalance,
      lastUpdated: now,
      updatedAt: now,
      history: nextHistory,
    };

    setData(prev => ({
      ...prev,
      lastModified: now,
      khata: prev.khata.map(c => (c.id === customerId ? updatedCustomer : c)),
    }));

    saveKhataCustomerToFirestore(updatedCustomer).catch(err => {
      console.warn('Firestore Khata transaction warning:', err);
    });

    logActivity(
      'Khata',
      `${type === 'credit' ? 'Credit Added' : 'Payment Recorded'}: ${existingCust.name || 'Customer'}`,
      `Amount: ${data.settings.currency} ${amount.toLocaleString()}${note ? ` | Note: ${note}` : ''}`,
      'payment',
      customerId
    );
  };

  /**
   * Edit an existing ledger transaction and recalculate customer balance
   */
  const handleEditKhataTransaction = (
    customerId: string,
    txId: string,
    updates: {
      type: 'credit' | 'payment';
      amount: number;
      note?: string;
      date?: string;
      receiptImage?: string;
    }
  ) => {
    if (!hasPermission(data.currentRole || 'admin', 'canDeleteKhata', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Editing ledger entries is restricted by Admin', 'error');
      return;
    }

    const existingCust = data.khata.find(c => c.id === customerId);
    if (!existingCust) return;
    const target = existingCust.history.find(t => t.id === txId);
    if (!target) return;

    const now = new Date().toISOString();
    const nextHistory = existingCust.history.map(t =>
      t.id === txId
        ? {
            ...t,
            type: updates.type,
            amount: updates.amount,
            paymentMethod: updates.type === 'payment' ? t.paymentMethod || 'Cash' : undefined,
            note: updates.note !== undefined ? updates.note : t.note,
            date: updates.date || t.date,
            receiptImage: updates.receiptImage !== undefined ? updates.receiptImage : t.receiptImage,
          }
        : t
    );

    const recalculatedBalance = nextHistory.reduce((acc, t) => {
      return t.type === 'credit' ? acc + t.amount : acc - t.amount;
    }, 0);

    const updatedCustomer: KhataCustomer = {
      ...existingCust,
      balance: recalculatedBalance,
      lastUpdated: now,
      updatedAt: now,
      history: nextHistory,
    };

    setData(prev => ({
      ...prev,
      lastModified: now,
      khata: prev.khata.map(c => (c.id === customerId ? updatedCustomer : c)),
    }));

    saveKhataCustomerToFirestore(updatedCustomer).catch(err => {
      console.warn('Firestore Khata tx edit warning:', err);
    });

    logActivity(
      'Khata',
      `Edited Ledger Entry: ${updatedCustomer.name}`,
      `${updates.type === 'credit' ? 'You Gave' : 'You Got'}: ${data.settings.currency} ${updates.amount.toLocaleString()}${updates.note ? ` | Note: ${updates.note}` : ''}`,
      'update',
      customerId
    );
    showToast('Ledger entry updated successfully', 'success');
  };

  /**
   * Delete a single mistaken transaction entry and recalculate balance (Admin only)
   */
  const handleDeleteKhataTransaction = (customerId: string, txId: string) => {
    if (!hasPermission(data.currentRole || 'admin', 'canDeleteKhata', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Deleting ledger entries is restricted by Admin', 'error');
      return;
    }

    const existingCust = data.khata.find(c => c.id === customerId);
    if (!existingCust) return;
    const target = existingCust.history.find(t => t.id === txId);
    if (!target) return;

    const now = new Date().toISOString();
    const removedAmount = target.amount;
    const nextHistory = existingCust.history.filter(t => t.id !== txId);
    const recalculatedBalance = nextHistory.reduce((acc, t) => {
      return t.type === 'credit' ? acc + t.amount : acc - t.amount;
    }, 0);

    const nextDeletedTxIds = Array.from(new Set([...(existingCust.deletedTxIds || []), txId]));

    const updatedCustomer: KhataCustomer = {
      ...existingCust,
      balance: recalculatedBalance,
      lastUpdated: now,
      updatedAt: now,
      deletedTxIds: nextDeletedTxIds,
      history: nextHistory,
    };

    setData(prev => ({
      ...prev,
      lastModified: now,
      khata: prev.khata.map(c => (c.id === customerId ? updatedCustomer : c)),
    }));

    saveKhataCustomerToFirestore(updatedCustomer).catch(err => {
      console.warn('Firestore Khata tx delete warning:', err);
    });
    logActivity(
      'Khata',
      `Removed Ledger Entry: ${updatedCustomer.name}`,
      `Removed ${data.settings.currency} ${removedAmount.toLocaleString()} entry`,
      'delete',
      customerId
    );
    showToast('Ledger entry removed and balance updated', 'info');
  };

  /**
   * Delete customer account from ledger (with tombstone)
   */
  const handleDeleteKhataCustomer = (customerId: string) => {
    if (!hasPermission(data.currentRole || 'admin', 'canDeleteKhata', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Deleting customer ledgers is restricted by Admin', 'error');
      return;
    }

    const now = new Date().toISOString();
    const targetCust = data.khata.find(c => c.id === customerId);
    const tombstoneRes = addTombstonesToMap(
      data.deletedIds,
      'khata',
      [customerId],
      data.deletedInventoryIds
    );

    setData(prev => {
      const prevTomb = addTombstonesToMap(
        prev.deletedIds,
        'khata',
        [customerId],
        prev.deletedInventoryIds
      );
      return {
        ...prev,
        lastModified: now,
        khata: prev.khata.filter(c => c.id !== customerId),
        deletedIds: prevTomb.deletedIds,
        deletedInventoryIds: prevTomb.deletedInventoryIds,
      };
    });

    deleteKhataCustomerFromFirestore(customerId).catch(err => {
      console.warn('Firestore delete Khata customer warning:', err);
    });
    saveRootConfigToFirestore({
      deletedIds: tombstoneRes.deletedIds,
      deletedInventoryIds: tombstoneRes.deletedInventoryIds,
    }).catch(() => {});

    if (targetCust) {
      logActivity(
        'Khata',
        `Deleted Customer Account: ${targetCust.name}`,
        `Removed balance: ${data.settings.currency} ${targetCust.balance}`,
        'delete',
        customerId
      );
    }

    showToast('Customer account deleted from Khata', 'info');
  };

  return {
    handleSaveKhataCustomer,
    handleSettleKhataBalance,
    handleUpdateKhataBalance,
    handleEditKhataTransaction,
    handleDeleteKhataTransaction,
    handleDeleteKhataCustomer,
    addKhataModalOpen,
    setAddKhataModalOpen,
    settleKhataModalOpen,
    setSettleKhataModalOpen,
    settleCustomer,
    setSettleCustomer,
    selectedKhataCustomerId,
    setSelectedKhataCustomerId,
  };
}
