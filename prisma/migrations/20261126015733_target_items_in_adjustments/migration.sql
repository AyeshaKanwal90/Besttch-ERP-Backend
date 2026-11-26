-- AlterTable
ALTER TABLE "stock_adjustment_lines" ADD COLUMN     "item_ids" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
