-- Gift cards are sold as a balance: they need no SKU, and nobody owes tax for buying one.
ALTER TABLE "products" ADD COLUMN "is_gift_card" BOOLEAN NOT NULL DEFAULT false;
