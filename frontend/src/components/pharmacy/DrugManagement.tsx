'use client';

import { PageHeader } from '@/components/ui/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingSkeleton } from '@/components/ui/skeleton';

import { useState, useEffect } from 'react';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useToast } from '@/hooks/use-toast';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import Link from 'next/link';
import {
  ArrowLeft,
  Search,
  Plus,
  Edit,
  Trash2,
  Filter,
  Pill,
  DollarSign,
  AlertTriangle,
} from 'lucide-react';
import { apiClient } from '@/lib/api';
import { getErrorMessage } from '@/lib/utils';

interface Drug {
  type?: string;
  id: string;
  name: string;
  price: number;
  manufacturerName: string;
  packSizeLabel: string;
  composition1?: string;
  composition2?: string;
  category?: string;
  dosageForm?: string;
  strength?: string;
  isDiscontinued: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export function DrugManagement() {
  const [confirm, confirmDialog] = useConfirm();
  const { toast } = useToast();
  const [drugs, setDrugs] = useState<Drug[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [selectedManufacturer, setSelectedManufacturer] = useState('all');
  const [categories, setCategories] = useState<string[]>([]);
  const [manufacturers, setManufacturers] = useState<string[]>([]);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [editingDrug, setEditingDrug] = useState<Drug | null>(null);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 20,
    total: 0,
    pages: 0,
  });

  // Form state for add/edit
  const [formData, setFormData] = useState({
    name: '',
    price: '',
    manufacturerName: '',
    packSizeLabel: '',
    composition1: '',
    composition2: '',
    category: '',
    dosageForm: '',
    strength: '',
    description: '',
    barcode: '',
    sku: '',
  });

  useEffect(() => {
    loadDrugs();
    loadCategories();
    loadManufacturers();
  }, [searchQuery, selectedCategory, selectedManufacturer, pagination.page]);

  const loadDrugs = async () => {
    try {
      setLoading(true);
      const params: Record<string, any> = {
        page: Math.max(1, pagination.page), // Ensure page is at least 1
        limit: Math.min(100, Math.max(1, pagination.limit)), // Ensure limit is between 1 and 100
        sortBy: 'recent',
        sortOrder: 'asc' as const,
      };

      // Only add optional parameters if they have values
      if (searchQuery && searchQuery.trim()) {
        params.search = searchQuery.trim();
      }
      if (selectedCategory !== 'all') {
        params.category = selectedCategory;
      }
      if (selectedManufacturer !== 'all') {
        params.manufacturer = selectedManufacturer;
      }

      const response = await apiClient.get<{
        data: Drug[];
        pagination?: { total?: number; pages?: number };
      }>('/drugs', params);
      setDrugs(response.data || []);
      setPagination((prev) => ({
        ...prev,
        total: response.pagination?.total || 0,
        pages: response.pagination?.pages || 0,
      }));
    } catch (error) {
      console.error('Failed to load drugs:', error);
    } finally {
      setLoading(false);
    }
  };

  const loadCategories = async () => {
    try {
      const response = await apiClient.get<string[]>('/drugs/categories');
      setCategories(response || []);
    } catch (error) {
      console.error('Failed to load categories:', error);
    }
  };

  const loadManufacturers = async () => {
    try {
      const response = await apiClient.get<string[]>('/drugs/manufacturers');
      setManufacturers(response || []);
    } catch (error) {
      console.error('Failed to load manufacturers:', error);
    }
  };

  const handleAddDrug = async () => {
    if (!validateProductMasterForm()) return;

    try {
      const drugData = {
        ...formData,
        price: parseFloat(formData.price) || 0,
      };

      await apiClient.post('/drugs', drugData);
      setShowAddDialog(false);
      resetForm();
      loadDrugs();
    } catch (error) {
      console.error('Failed to add drug:', error);
      toast({ variant: 'destructive', title: 'Could not add the drug', description: getErrorMessage(error) });
    }
  };

  const handleEditDrug = async () => {
    if (!editingDrug) return;
    if (!validateProductMasterForm()) return;

    try {
      const drugData = {
        ...formData,
        price: parseFloat(formData.price) || 0,
      };

      await apiClient.patch(`/drugs/${editingDrug.id}`, drugData);
      setEditingDrug(null);
      resetForm();
      loadDrugs();
    } catch (error) {
      console.error('Failed to update drug:', error);
      toast({ variant: 'destructive', title: `Could not update ${editingDrug.name}`, description: getErrorMessage(error) });
    }
  };

  const medicineForm = !['cosmetic', 'consumable'].includes(editingDrug?.type || '');

  const validateProductMasterForm = () => {
    const requiredFields: Array<[keyof typeof formData, string]> = [
      ['name', 'Drug name'],
      ['manufacturerName', 'Manufacturer'],
      ['packSizeLabel', 'Pack size'],
      ['composition1', 'Primary composition'],
      ['category', 'Category'],
      ['dosageForm', 'Dosage form'],
      ['strength', 'Strength'],
    ];

    const missing = requiredFields
      .filter(([field]) => (medicineForm || ['name', 'packSizeLabel', 'category'].includes(field)) && !formData[field]?.trim())
      .map(([, label]) => label);

    if (missing.length > 0) {
      toast({ variant: 'warning', title: 'Fill the required fields', description: missing.join(', ') });
      return false;
    }

    return true;
  };

  const handleDeleteDrug = async (drug: Drug) => {
    if (!(await confirm({
      title: `Delete ${drug.name}?`,
      description: 'It will be removed from the drug database.',
      confirmLabel: 'Delete drug',
      destructive: true,
    }))) return;

    try {
      await apiClient.delete(`/drugs/${drug.id}`);
      loadDrugs();
    } catch (error) {
      console.error('Failed to delete drug:', error);
      toast({ variant: 'destructive', title: `Could not delete ${drug.name}`, description: 'Try again.' });
    }
  };

  const resetForm = () => {
    setFormData({
      name: '',
      price: '',
      manufacturerName: '',
      packSizeLabel: '',
      composition1: '',
      composition2: '',
      category: '',
      dosageForm: '',
      strength: '',
      description: '',
      barcode: '',
      sku: '',
    });
  };

  const openEditDialog = (drug: Drug) => {
    setEditingDrug(drug);
    setFormData({
      name: drug.name,
      price: drug.price.toString(),
      manufacturerName: drug.manufacturerName,
      packSizeLabel: drug.packSizeLabel,
      composition1: drug.composition1 || '',
      composition2: drug.composition2 || '',
      category: drug.category || '',
      dosageForm: drug.dosageForm || '',
      strength: drug.strength || '',
      description: '',
      barcode: '',
      sku: '',
    });
  };

  const clearFilters = () => {
    setSearchQuery('');
    setSelectedCategory('all');
    setSelectedManufacturer('all');
    setPagination((prev) => ({ ...prev, page: 1 }));
  };

  return (
    <div className="space-y-6">
      {confirmDialog}
      {/* Header */}
      <PageHeader title="Drug Database" actions={
        <>
        <Button variant="outline" asChild>
          <Link href="/dashboard/pharmacy">
            <ArrowLeft className="h-4 w-4" />
            Pharmacy Desk
          </Link>
        </Button>
        <Button onClick={() => setShowAddDialog(true)}>
          <Plus className="h-4 w-4 mr-2" />
          Add drug
        </Button>
        </>
      } />

      {/* Stats Cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
        <Card className="gap-0 py-0">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">Total Drugs</p>
                <p className="text-2xl font-bold">
                  {pagination.total.toLocaleString()}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="gap-0 py-0">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">Categories</p>
                <p className="text-2xl font-bold">{categories.length}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="gap-0 py-0">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">Manufacturers</p>
                <p className="text-2xl font-bold">{manufacturers.length}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="gap-0 py-0">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">Active Drugs</p>
                <p className="text-2xl font-bold">
                  {drugs.filter((d) => d.isActive).length}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Search and Filters */}
      <Card className="gap-0 py-0">
        <CardContent className="p-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <Label htmlFor="drug-search">Search</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  id="drug-search"
                  placeholder="Name or composition"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>

            <div>
              <Label htmlFor="drug-category">Category</Label>
              <Select
                value={selectedCategory}
                onValueChange={setSelectedCategory}
              >
                <SelectTrigger id="drug-category" className="w-full">
                  <SelectValue placeholder="All categories" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All categories</SelectItem>
                  {categories.map((category) => (
                    <SelectItem key={category} value={category}>
                      {category}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="drug-manufacturer">Manufacturer</Label>
              <Select
                value={selectedManufacturer}
                onValueChange={setSelectedManufacturer}
              >
                <SelectTrigger id="drug-manufacturer" className="w-full">
                  <SelectValue placeholder="All manufacturers" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All manufacturers</SelectItem>
                  {manufacturers.slice(0, 50).map((manufacturer) => (
                    <SelectItem key={manufacturer} value={manufacturer}>
                      {manufacturer}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-end">
              <Button
                variant="outline"
                onClick={clearFilters}
                className="w-full"
              >
                <Filter className="h-4 w-4 mr-2" />
                Clear filters
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Drugs List */}
      <Card>
        <CardHeader>
          <CardTitle>Drugs ({pagination.total})</CardTitle>
          {drugs.length < pagination.total && (
            <CardDescription>
              Showing {drugs.length} of {pagination.total}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {loading ? (
            <LoadingSkeleton label="Loading drugs…" variant="cards" />
          ) : drugs.length === 0 ? (
            <EmptyState title="No drugs found" description="Adjust your search or add a drug to the database." icon={Pill} action={<Button onClick={() => setShowAddDialog(true)}><Plus className="size-4" />Add drug</Button>} />
          ) : (
            <div className="space-y-4">
              {drugs.map((drug) => (
                <div
                  key={drug.id}
                  className="border rounded-lg p-4 hover:bg-accent"
                >
                  <div className="flex justify-between items-start">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-2">
                        <h3 className="font-semibold text-lg">{drug.name}</h3>
                        {drug.isDiscontinued && (
                          <Badge variant="destructive">Discontinued</Badge>
                        )}
                        {!drug.isActive && (
                          <Badge variant="secondary">Inactive</Badge>
                        )}
                        {drug.category && (
                          <Badge variant="outline">{drug.category}</Badge>
                        )}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm text-muted-foreground">
                        <div>
                          <p>
                            <strong>Manufacturer:</strong>{' '}
                            {drug.manufacturerName}
                          </p>
                          <p>
                            <strong>Pack Size:</strong> {drug.packSizeLabel}
                          </p>
                        </div>
                        <div>
                          {drug.composition1 && (
                            <p>
                              <strong>Composition:</strong> {drug.composition1}
                            </p>
                          )}
                          {drug.strength && (
                            <p>
                              <strong>Strength:</strong> {drug.strength}
                            </p>
                          )}
                        </div>
                        <div>
                          <p>
                            <strong>Price:</strong> ₹{drug.price.toFixed(2)}
                          </p>
                          {drug.dosageForm && (
                            <p>
                              <strong>Form:</strong> {drug.dosageForm}
                            </p>
                          )}
                        </div>
                      </div>

                      {drug.composition2 && (
                        <p className="text-sm text-info-text mt-2">
                          <strong>Additional:</strong> {drug.composition2}
                        </p>
                      )}
                    </div>

                    <div className="flex gap-2 ml-4">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Edit ${drug.name}`}
                        onClick={() => openEditDialog(drug)}
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete ${drug.name}`}
                        onClick={() => handleDeleteDrug(drug)}
                        className="text-destructive hover:text-destructive-text"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}

              {/* Pagination */}
              {pagination.pages > 1 && (
                <div className="flex justify-center items-center gap-2 mt-6">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pagination.page === 1}
                    onClick={() =>
                      setPagination((prev) => ({
                        ...prev,
                        page: prev.page - 1,
                      }))
                    }
                  >
                    Previous
                  </Button>

                  <span className="text-sm text-muted-foreground">
                    Page {pagination.page} of {pagination.pages}
                  </span>

                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pagination.page === pagination.pages}
                    onClick={() =>
                      setPagination((prev) => ({
                        ...prev,
                        page: prev.page + 1,
                      }))
                    }
                  >
                    Next
                  </Button>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Add/Edit Drug Dialog */}
      <Dialog
        open={showAddDialog || !!editingDrug}
        onOpenChange={(open: boolean) => {
          if (!open) {
            setShowAddDialog(false);
            setEditingDrug(null);
            resetForm();
          }
        }}
      >
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingDrug ? 'Edit drug' : 'Add drug'}
            </DialogTitle>
          </DialogHeader>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="name">Drug Name *</Label>
              <Input
                id="name"
                value={formData.name}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, name: e.target.value }))
                }
                placeholder="e.g., Paracetamol 500mg Tablet"
                required
              />
            </div>

            <div>
              <Label htmlFor="price">Price (₹) *</Label>
              <Input
                id="price"
                type="number"
                step="0.01"
                value={formData.price}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, price: e.target.value }))
                }
                placeholder="0.00"
                min="0"
                required
              />
            </div>

            <div>
              <Label htmlFor="manufacturerName">Manufacturer{medicineForm ? ' *' : ' (optional)'}</Label>
              <Input
                id="manufacturerName"
                value={formData.manufacturerName}
                onChange={(e) =>
                  setFormData((prev) => ({
                    ...prev,
                    manufacturerName: e.target.value,
                  }))
                }
                placeholder="e.g., Sun Pharmaceuticals"
                required={medicineForm}
              />
            </div>

            <div>
              <Label htmlFor="packSizeLabel">Pack Size *</Label>
              <Input
                id="packSizeLabel"
                value={formData.packSizeLabel}
                onChange={(e) =>
                  setFormData((prev) => ({
                    ...prev,
                    packSizeLabel: e.target.value,
                  }))
                }
                placeholder="e.g., strip of 10 tablets"
                required
              />
            </div>

            <div>
              <Label htmlFor="composition1">Primary Composition{medicineForm ? ' *' : ' (optional)'}</Label>
              <Input
                id="composition1"
                value={formData.composition1}
                onChange={(e) =>
                  setFormData((prev) => ({
                    ...prev,
                    composition1: e.target.value,
                  }))
                }
                placeholder="e.g., Paracetamol (500mg)"
                required={medicineForm}
              />
            </div>

            <div>
              <Label htmlFor="composition2">Secondary Composition</Label>
              <Input
                id="composition2"
                value={formData.composition2}
                onChange={(e) =>
                  setFormData((prev) => ({
                    ...prev,
                    composition2: e.target.value,
                  }))
                }
                placeholder="e.g., Caffeine (65mg)"
              />
            </div>

            <div>
              <Label htmlFor="category">Category *</Label>
              <Input
                id="category"
                value={formData.category}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, category: e.target.value }))
                }
                placeholder="e.g., Analgesics"
                required
              />
            </div>

            <div>
              <Label htmlFor="dosageForm">Dosage Form{medicineForm ? ' *' : ' (optional)'}</Label>
              <Input
                id="dosageForm"
                value={formData.dosageForm}
                onChange={(e) =>
                  setFormData((prev) => ({
                    ...prev,
                    dosageForm: e.target.value,
                  }))
                }
                placeholder="e.g., Tablet"
                required={medicineForm}
              />
            </div>

            <div>
              <Label htmlFor="strength">Strength{medicineForm ? ' *' : ' (optional)'}</Label>
              <Input
                id="strength"
                value={formData.strength}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, strength: e.target.value }))
                }
                placeholder="e.g., 500mg"
                required={medicineForm}
              />
            </div>

            <div>
              <Label htmlFor="barcode">Barcode</Label>
              <Input
                id="barcode"
                value={formData.barcode}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, barcode: e.target.value }))
                }
                placeholder="e.g., 1234567890123"
              />
            </div>
          </div>

          <div>
            <Label htmlFor="description">Description</Label>
            <Textarea
              id="description"
              value={formData.description}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  description: e.target.value,
                }))
              }
              placeholder="Additional description..."
              rows={3}
            />
          </div>

          <div className="flex gap-2 justify-end">
            <Button
              variant="outline"
              onClick={() => {
                setShowAddDialog(false);
                setEditingDrug(null);
                resetForm();
              }}
            >
              Cancel
            </Button>
            <Button onClick={editingDrug ? handleEditDrug : handleAddDrug}>
              {editingDrug ? 'Update Drug' : 'Add Drug'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
