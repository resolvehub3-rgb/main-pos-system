import type { ProductCategory } from '../types/index.ts';

export interface TemplateSubcategoryItem {
  key: string;
  name: string;
  description?: string;
}

export interface TemplateCategoryItem {
  key: string;
  name: string;
  description?: string;
  color: string;
  subcategories: TemplateSubcategoryItem[];
}

export interface CategoryTemplate {
  id: string;
  name: string;
  shortLabel: string;
  description: string;
  categories: TemplateCategoryItem[];
}

export interface CategoryBatchInput {
  templateName?: string;
  items: Array<{
    name: string;
    description?: string;
    color?: string;
    subcategories?: Array<{
      name: string;
      description?: string;
      color?: string;
    }>;
  }>;
}

export interface TemplateSelectionState {
  /** Checked keys for main categories (`cat.key`) */
  selectedParents: Record<string, boolean>;
  /** Checked keys for subcategories (`sub.key`) */
  selectedSubs: Record<string, boolean>;
}

/**
 * Opt-in store-type category presets for Ghanaian retail businesses.
 *
 * New shops ALWAYS start with zero categories; an owner explicitly chooses a
 * preset inside Inventory -> Categories, previews & customizes the tree, and
 * saves only the selected rows into `product_categories`.
 */
export const CATEGORY_TEMPLATES: CategoryTemplate[] = [
  {
    id: 'supermarket-minimart',
    name: 'Supermarket / Mini-Mart',
    shortLabel: 'Supermarket / Mini-Mart',
    description:
      '10 core supermarket departments with optional subcategories covering drinks, staples, cold store, toiletries, and general goods.',
    categories: [
      {
        key: 'sm-water-soft-drinks',
        name: 'Water & Soft Drinks',
        description: 'Bottled water, sachet water, minerals, malt, and juices',
        color: '#0284C7',
        subcategories: [
          { key: 'sm-water-bottled', name: 'Bottled & Sachet Water', description: '500ml, 750ml, 1.5L & sachet packs' },
          { key: 'sm-soft-drinks', name: 'Soft Drinks & Malt', description: 'Carbonated drinks, cola, and non-alcoholic malt' },
          { key: 'sm-juices-energy', name: 'Juices & Energy Drinks', description: 'Fruit juices, smoothies, and energy drinks' },
        ],
      },
      {
        key: 'sm-alcoholic-drinks',
        name: 'Alcoholic Drinks',
        description: 'Beers, wines, bitters, and spirits (uncheck if not stocked)',
        color: '#9333EA',
        subcategories: [
          { key: 'sm-beer-cider', name: 'Beer & Cider', description: 'Local & imported lagers, stout, and ciders' },
          { key: 'sm-wines-spirits', name: 'Wines & Spirits', description: 'Table wines, whisky, gin, vodka, and schnapps' },
          { key: 'sm-bitters-rtd', name: 'Bitters & Ready-to-Drink', description: 'Herbal bitters and pre-mixed bottles/cans' },
        ],
      },
      {
        key: 'sm-groceries-staples',
        name: 'Groceries & Staples',
        description: 'Rice, grains, cooking oils, canned foods, and seasonings',
        color: '#D97706',
        subcategories: [
          { key: 'sm-rice-grains', name: 'Rice, Grains & Flour', description: 'Perfumed rice, local rice, gari, pasta, and flour' },
          { key: 'sm-oils-fats', name: 'Cooking Oils & Fats', description: 'Vegetable oil, palm oil, coconut oil, and margarine' },
          { key: 'sm-canned-packaged', name: 'Canned & Packaged Foods', description: 'Tomato paste, mackerel, sardines, and corned beef' },
          { key: 'sm-spices-sauces', name: 'Spices, Seasonings & Sauces', description: 'Bouillon cubes, salt, pepper, ketchup, and soy sauce' },
        ],
      },
      {
        key: 'sm-dairy-breakfast',
        name: 'Dairy, Eggs & Breakfast',
        description: 'Milk, beverages, bread, cereals, eggs, and spreads',
        color: '#F59E0B',
        subcategories: [
          { key: 'sm-milk', name: 'Evaporated & Powdered Milk', description: 'Tinned milk, sachet milk, and creamers' },
          { key: 'sm-tea-coffee-milo', name: 'Tea, Coffee & Cocoa Drinks', description: 'Milo, drinking chocolate, tea bags, and coffee' },
          { key: 'sm-bread-cereals', name: 'Bread, Cereals & Oats', description: 'Loaves, oats, cornflakes, and breakfast spreads' },
          { key: 'sm-eggs-chilled', name: 'Eggs, Butter & Yoghurt', description: 'Crates of eggs, butter, cheese, and yoghurts' },
        ],
      },
      {
        key: 'sm-snacks-sweets',
        name: 'Snacks, Biscuits & Sweets',
        description: 'Biscuits, chocolates, chips, nuts, and chewing gum',
        color: '#EC4899',
        subcategories: [
          { key: 'sm-biscuits', name: 'Biscuits & Crackers', description: 'Sweet biscuits, wafers, and cream crackers' },
          { key: 'sm-chocolates-candies', name: 'Chocolates & Candies', description: 'Chocolate bars, toffees, mints, and gum' },
          { key: 'sm-chips-nuts', name: 'Chips, Crisps & Nuts', description: 'Plantain chips, potato crisps, and roasted nuts' },
        ],
      },
      {
        key: 'sm-frozen-cold',
        name: 'Frozen & Cold Store',
        description: 'Frozen poultry, meat, fish, sausages, and ice cream',
        color: '#0EA5E9',
        subcategories: [
          { key: 'sm-frozen-poultry-meat', name: 'Frozen Chicken & Meat', description: 'Chicken wings, thighs, gizzards, beef, and pork' },
          { key: 'sm-frozen-fish', name: 'Frozen Fish & Seafood', description: 'Mackerel, tilapia, salmon, and prawns' },
          { key: 'sm-sausages-icecream', name: 'Sausages & Ice Cream', description: 'Franks, burgers, and ice cream tubs/cones' },
        ],
      },
      {
        key: 'sm-toiletries',
        name: 'Toiletries & Personal Care',
        description: 'Soaps, oral care, deodorants, skincare, and sanitary items',
        color: '#10B981',
        subcategories: [
          { key: 'sm-soaps-bodywash', name: 'Bath Soaps & Body Wash', description: 'Bar soaps, shower gels, and hand wash' },
          { key: 'sm-oral-deodorant', name: 'Oral Care & Deodorants', description: 'Toothpaste, toothbrushes, roll-ons, and sprays' },
          { key: 'sm-skin-hair', name: 'Lotions & Hair Care', description: 'Body creams, pomades, shampoos, and oils' },
          { key: 'sm-sanitary-tissue', name: 'Sanitary & Toilet Tissue', description: 'Toilet rolls, sanitary pads, and facial tissues' },
        ],
      },
      {
        key: 'sm-household-cleaning',
        name: 'Household & Cleaning',
        description: 'Laundry detergents, bleach, dish soap, and pest control',
        color: '#14B8A6',
        subcategories: [
          { key: 'sm-laundry', name: 'Laundry Detergents & Bleach', description: 'Washing powder, liquid detergent, and stain removers' },
          { key: 'sm-surface-dish', name: 'Dish & Surface Cleaners', description: 'Dishwashing liquid, floor disinfectants, and sponges' },
          { key: 'sm-pest-air', name: 'Pest Control & Air Care', description: 'Insecticide sprays, mosquito coils, and air fresheners' },
        ],
      },
      {
        key: 'sm-baby-care',
        name: 'Baby Care & Essentials',
        description: 'Diapers, wipes, baby formula, cereals, and baby toiletries',
        color: '#6366F1',
        subcategories: [
          { key: 'sm-diapers-wipes', name: 'Diapers & Baby Wipes', description: 'Disposable diapers and gentle cleansing wipes' },
          { key: 'sm-baby-food', name: 'Baby Food & Formula', description: 'Infant formula, Cerelac, and baby rusks' },
          { key: 'sm-baby-toiletries', name: 'Baby Lotions & Powder', description: 'Baby soap, oil, jelly, and diaper rash creams' },
        ],
      },
      {
        key: 'sm-general-merchandise',
        name: 'General Merchandise',
        description: 'Batteries, bulbs, foil, plastics, and everyday hard goods',
        color: '#64748B',
        subcategories: [
          { key: 'sm-home-plastics', name: 'Kitchen Foil, Bags & Plastics', description: 'Polythene bags, foil, cling film, and food containers' },
          { key: 'sm-batteries-bulbs', name: 'Batteries, Bulbs & Matches', description: 'Dry cells, LED bulbs, lighters, and mosquito nets' },
          { key: 'sm-stationery-misc', name: 'Stationery & Sundries', description: 'Exercise books, pens, glue, and small accessories' },
        ],
      },
    ],
  },
  {
    id: 'provision-cold-store',
    name: 'Provision Shop / Cold Store',
    shortLabel: 'Provision / Cold Store',
    description:
      'Built for neighborhood provision shops and cold stores: frozen meats & fish, sachet/bottled drinks, breakfast provisions, and cooking staples.',
    categories: [
      {
        key: 'pc-water-minerals',
        name: 'Water & Minerals',
        description: 'Sachet water, bottled water, minerals, and malt drinks',
        color: '#0284C7',
        subcategories: [
          { key: 'pc-sachet-bottled', name: 'Sachet & Bottled Water' },
          { key: 'pc-minerals-malt', name: 'Minerals, Malt & Sobolo' },
          { key: 'pc-energy-drinks', name: 'Energy & Glucose Drinks' },
        ],
      },
      {
        key: 'pc-cold-store',
        name: 'Cold Store & Frozen',
        description: 'Frozen poultry, fish, sausages, and chilled dairy',
        color: '#0EA5E9',
        subcategories: [
          { key: 'pc-frozen-chicken', name: 'Frozen Chicken & Parts', description: 'Wings, thighs, gizzards, and full birds' },
          { key: 'pc-frozen-fish', name: 'Frozen Fish & Tilapia', description: 'Mackerel, herring, red fish, and tilapia' },
          { key: 'pc-meat-sausages', name: 'Beef, Pork & Sausages' },
          { key: 'pc-ice-cream-fan', name: 'Ice Cream & Fan Milk' },
        ],
      },
      {
        key: 'pc-provisions-breakfast',
        name: 'Provisions & Breakfast',
        description: 'Milo, milk, sugar, bread, margarine, and cereals',
        color: '#F59E0B',
        subcategories: [
          { key: 'pc-milk-beverages', name: 'Milk, Milo, Tea & Sugar' },
          { key: 'pc-bread-spreads', name: 'Bread, Blue Band & Jam' },
          { key: 'pc-biscuits-oats', name: 'Biscuits, Oats & Cereals' },
        ],
      },
      {
        key: 'pc-cooking-staples',
        name: 'Cooking Staples',
        description: 'Rice, gari, cooking oil, tomato paste, tin fish, and spices',
        color: '#D97706',
        subcategories: [
          { key: 'pc-rice-gari', name: 'Rice, Gari & Beans' },
          { key: 'pc-oil-paste', name: 'Cooking Oil & Tomato Paste' },
          { key: 'pc-tinfish-spices', name: 'Sardines, Mackerel & Spices' },
        ],
      },
      {
        key: 'pc-snacks-sweets',
        name: 'Snacks & Confectionery',
        description: 'Toffees, chocolates, plantain chips, and groundnuts',
        color: '#EC4899',
        subcategories: [
          { key: 'pc-toffees-gum', name: 'Toffees, Chocolate & Gum' },
          { key: 'pc-chips-nuts', name: 'Plantain Chips & Groundnuts' },
        ],
      },
      {
        key: 'pc-toiletries-cleaning',
        name: 'Toiletries & Home Care',
        description: 'Washing powder, bar soap, tissue, pads, and mosquito coils',
        color: '#10B981',
        subcategories: [
          { key: 'pc-soap-detergent', name: 'Washing Powder & Key Soap' },
          { key: 'pc-bath-tissue', name: 'Bath Soap, Pomade & Tissue' },
          { key: 'pc-coils-sprays', name: 'Mosquito Coils & Sprays' },
        ],
      },
      {
        key: 'pc-alcoholic-drinks',
        name: 'Alcoholic Drinks',
        description: 'Beers, stout, bitters, and schnapps (uncheck if not stocked)',
        color: '#9333EA',
        subcategories: [
          { key: 'pc-beers-stout', name: 'Beers & Stout' },
          { key: 'pc-bitters-schnapps', name: 'Bitters & Schnapps' },
        ],
      },
    ],
  },
  {
    id: 'pharmacy-chemical',
    name: 'Pharmacy / Licensed Chemical Shop',
    shortLabel: 'Pharmacy / Chemical Shop',
    description:
      'Organized for Ghanaian community pharmacies and licensed chemical shops: OTC relief, antimalarials, first aid, vitamins, and maternal care.',
    categories: [
      {
        key: 'ph-pain-fever',
        name: 'Pain & Fever Relief',
        description: 'Paracetamol, analgesics, and anti-inflammatory medicine',
        color: '#DC2626',
        subcategories: [
          { key: 'ph-analgesics', name: 'Paracetamol & Painkillers' },
          { key: 'ph-muscle-balms', name: 'Muscle Rubs & Balms' },
        ],
      },
      {
        key: 'ph-malaria-infection',
        name: 'Malaria & Infection Care',
        description: 'Antimalarials, dewormers, antifungals, and prescription anti-infectives',
        color: '#EA580C',
        subcategories: [
          { key: 'ph-antimalarials', name: 'Antimalarials & Test Kits' },
          { key: 'ph-dewormers-antifungal', name: 'Dewormers & Antifungals' },
          { key: 'ph-antibiotics-rx', name: 'Antibiotics (Rx Only)' },
        ],
      },
      {
        key: 'ph-cold-cough',
        name: 'Cold, Cough & Allergy',
        description: 'Cough mixtures, lozenges, antihistamines, and nasal drops',
        color: '#0284C7',
        subcategories: [
          { key: 'ph-cough-syrups', name: 'Cough Syrups & Lozenges' },
          { key: 'ph-allergy-sinus', name: 'Antihistamines & Nasal Sprays' },
        ],
      },
      {
        key: 'ph-digestive',
        name: 'Digestive & Stomach Care',
        description: 'Antacids, ulcer relief, ORS, and probiotics',
        color: '#D97706',
        subcategories: [
          { key: 'ph-antacids', name: 'Antacids & Ulcer Relief' },
          { key: 'ph-ors-laxatives', name: 'ORS, Zinc & Laxatives' },
        ],
      },
      {
        key: 'ph-vitamins-tonics',
        name: 'Vitamins & Blood Tonics',
        description: 'Multivitamins, iron tonics, Vitamin C, and herbal boosters',
        color: '#16A34A',
        subcategories: [
          { key: 'ph-multivitamins', name: 'Multivitamins & Minerals' },
          { key: 'ph-blood-tonics', name: 'Blood Tonics & Iron' },
        ],
      },
      {
        key: 'ph-first-aid',
        name: 'First Aid & Medical Supplies',
        description: 'Plasters, bandages, methylated spirit, gloves, and devices',
        color: '#0D9488',
        subcategories: [
          { key: 'ph-wound-care', name: 'Bandages, Plasters & Antiseptics' },
          { key: 'ph-devices-diagnostics', name: 'Thermometers, BP & Glucometers' },
        ],
      },
      {
        key: 'ph-maternal-baby',
        name: 'Maternal, Baby & Family Health',
        description: 'Gripe water, baby vitamins, pregnancy tests, and family planning',
        color: '#6366F1',
        subcategories: [
          { key: 'ph-baby-meds', name: 'Baby Syrups & Gripe Water' },
          { key: 'ph-family-planning', name: 'Contraceptives & Test Strips' },
        ],
      },
      {
        key: 'ph-chronic-rx',
        name: 'Chronic Care & Eye/Ear (Rx)',
        description: 'Blood pressure, diabetes, asthma inhalers, and eye/ear drops',
        color: '#475569',
        subcategories: [
          { key: 'ph-bp-diabetes', name: 'Blood Pressure & Diabetes (Rx)' },
          { key: 'ph-eye-ear-asthma', name: 'Eye/Ear Drops & Inhalers' },
        ],
      },
    ],
  },
  {
    id: 'cosmetics-beauty',
    name: 'Cosmetics & Beauty Supply',
    shortLabel: 'Cosmetics & Beauty',
    description:
      'Designed for beauty shops, wig & braiding stores, skincare boutiques, and salons.',
    categories: [
      {
        key: 'cb-hair-extensions',
        name: 'Hair Extensions & Wigs',
        description: 'Braiding hair, weaves, wigs, lace glue, and wig care',
        color: '#9333EA',
        subcategories: [
          { key: 'cb-braiding-crochet', name: 'Braiding Hair & Crochet' },
          { key: 'cb-wigs-weaves', name: 'Wigs, Bundles & Closures' },
          { key: 'cb-lace-glue', name: 'Lace Glue, Removers & Sprays' },
        ],
      },
      {
        key: 'cb-hair-care',
        name: 'Hair Care & Styling',
        description: 'Shampoos, conditioners, hair oils, relaxers, and edge control',
        color: '#EC4899',
        subcategories: [
          { key: 'cb-shampoo-cond', name: 'Shampoos & Conditioners' },
          { key: 'cb-oils-pomades', name: 'Hair Food, Oils & Pomades' },
          { key: 'cb-gels-relaxers', name: 'Gels, Edge Control & Relaxers' },
        ],
      },
      {
        key: 'cb-skincare',
        name: 'Skincare & Body Care',
        description: 'Body lotions, facial cleansers, serums, black soap, and scrubs',
        color: '#F59E0B',
        subcategories: [
          { key: 'cb-body-lotions', name: 'Body Lotions, Butters & Oils' },
          { key: 'cb-face-serums', name: 'Facial Cleansers, Toners & Serums' },
          { key: 'cb-soaps-scrubs', name: 'Beauty Soaps & Body Scrubs' },
        ],
      },
      {
        key: 'cb-makeup-nails',
        name: 'Makeup & Nails',
        description: 'Foundations, powders, lipsticks, lashes, and nail supplies',
        color: '#E11D48',
        subcategories: [
          { key: 'cb-face-makeup', name: 'Foundations, Powders & Concealers' },
          { key: 'cb-lips-eyes', name: 'Lipsticks, Glosses, Lashes & Brows' },
          { key: 'cb-nails', name: 'Nail Polish, Acrylics & Press-Ons' },
        ],
      },
      {
        key: 'cb-fragrances',
        name: 'Fragrances & Deodorants',
        description: 'Perfumes, body mists, roll-ons, and sprays',
        color: '#0EA5E9',
        subcategories: [
          { key: 'cb-perfumes-mists', name: 'Perfumes & Body Mists' },
          { key: 'cb-deodorants', name: 'Roll-ons & Antiperspirants' },
        ],
      },
      {
        key: 'cb-tools-accessories',
        name: 'Beauty Tools & Accessories',
        description: 'Brushes, combs, bonnets, clippers, dryers, and mirrors',
        color: '#64748B',
        subcategories: [
          { key: 'cb-brushes-combs', name: 'Combs, Brushes & Clippers' },
          { key: 'cb-bonnets-rollers', name: 'Bonnets, Caps & Hair Rollers' },
        ],
      },
    ],
  },
  {
    id: 'wholesale-beverage',
    name: 'Wholesale / Beverage & Liquor Depot',
    shortLabel: 'Beverage & Liquor Depot',
    description:
      'Built for wholesale drink depots, bars, and distributors selling cartons, crates, packs, and bottles.',
    categories: [
      {
        key: 'wb-water-cartons',
        name: 'Water (Cartons & Packs)',
        description: 'Sachet water bags and bottled water packs by carton',
        color: '#0284C7',
        subcategories: [
          { key: 'wb-sachet-bags', name: 'Sachet Water Bags' },
          { key: 'wb-bottled-packs', name: 'Bottled Water Packs (500ml / 1.5L)' },
        ],
      },
      {
        key: 'wb-soft-drinks',
        name: 'Soft Drinks & Malt (Crates/Packs)',
        description: 'Carbonated drinks, malt crates, and fruit juice cartons',
        color: '#F97316',
        subcategories: [
          { key: 'wb-carbonated-packs', name: 'Carbonated Soft Drink Packs' },
          { key: 'wb-malt-crates', name: 'Malt & Non-Alcoholic Crates' },
          { key: 'wb-juice-cartons', name: 'Fruit Juice Cartons' },
        ],
      },
      {
        key: 'wb-energy-sports',
        name: 'Energy & Sports Drinks',
        description: 'Canned and bottled energy drinks by pack or single unit',
        color: '#EAB308',
        subcategories: [
          { key: 'wb-canned-energy', name: 'Canned Energy Packs' },
          { key: 'wb-bottled-energy', name: 'Bottled Energy & Glucose Packs' },
        ],
      },
      {
        key: 'wb-beer-stout',
        name: 'Beer, Stout & Cider',
        description: 'Local & imported lagers, stout crates, and ciders',
        color: '#D97706',
        subcategories: [
          { key: 'wb-lager-crates', name: 'Local & Imported Lager Crates' },
          { key: 'wb-stout-cider', name: 'Stout & Cider Packs' },
        ],
      },
      {
        key: 'wb-wines',
        name: 'Wines & Champagne',
        description: 'Red, white, sparkling, and non-alcoholic celebration wines',
        color: '#9333EA',
        subcategories: [
          { key: 'wb-red-white-wine', name: 'Red, White & Rosé Wines' },
          { key: 'wb-sparkling-nonalc', name: 'Champagne & Non-Alcoholic Sparkling' },
        ],
      },
      {
        key: 'wb-spirits-bitters',
        name: 'Spirits & Bitters',
        description: 'Herbal bitters, gin, whisky, vodka, rum, and schnapps',
        color: '#7C3AED',
        subcategories: [
          { key: 'wb-herbal-bitters', name: 'Herbal Bitters (Bottles & Cartons)' },
          { key: 'wb-spirits-schnapps', name: 'Whisky, Gin, Vodka, Rum & Schnapps' },
        ],
      },
      {
        key: 'wb-mixers-disposables',
        name: 'Bar Mixers, Ice & Cups',
        description: 'Tonic water, soda mixers, ice bags, and disposable cups',
        color: '#0D9488',
        subcategories: [
          { key: 'wb-mixers', name: 'Tonic, Soda Water & Cocktail Mixers' },
          { key: 'wb-ice-cups', name: 'Ice Bags, Straws & Disposable Cups' },
        ],
      },
    ],
  },
  {
    id: 'hardware-electronics',
    name: 'Hardware & Electronics',
    shortLabel: 'Hardware & Electronics',
    description:
      'Suited for electricals, plumbing supplies, tools, paints, fasteners, and mobile/audio accessories.',
    categories: [
      {
        key: 'he-electricals',
        name: 'Electricals & Lighting',
        description: 'LED bulbs, cables, switches, sockets, and voltage protectors',
        color: '#EAB308',
        subcategories: [
          { key: 'he-bulbs-lighting', name: 'LED Bulbs, Tubes & Floodlights' },
          { key: 'he-cables-switches', name: 'Cables, Switches & Sockets' },
          { key: 'he-extensions-ups', name: 'Extension Boards & Guards' },
        ],
      },
      {
        key: 'he-plumbing',
        name: 'Plumbing & Water Fittings',
        description: 'PVC pipes, elbows, taps, shower heads, and sealants',
        color: '#0284C7',
        subcategories: [
          { key: 'he-pvc-pipes', name: 'PVC Pipes, Elbows & Tees' },
          { key: 'he-taps-valves', name: 'Taps, Valves & Shower Heads' },
          { key: 'he-adhesives', name: 'PVC Glue, Tape & Sealants' },
        ],
      },
      {
        key: 'he-tools',
        name: 'Hand & Power Tools',
        description: 'Hammers, pliers, screwdrivers, drills, grinders, and tapes',
        color: '#EA580C',
        subcategories: [
          { key: 'he-hand-tools', name: 'Hammers, Pliers & Screwdrivers' },
          { key: 'he-power-tools', name: 'Drills, Grinders & Cutting Discs' },
        ],
      },
      {
        key: 'he-paints',
        name: 'Paints & Finishes',
        description: 'Emulsion & gloss paints, brushes, rollers, and thinners',
        color: '#10B981',
        subcategories: [
          { key: 'he-paints-coatings', name: 'Emulsion, Oil & Gloss Paints' },
          { key: 'he-brushes-rollers', name: 'Brushes, Rollers & Thinners' },
        ],
      },
      {
        key: 'he-locks-fasteners',
        name: 'Locks, Hinges & Fasteners',
        description: 'Padlocks, door locks, nails, screws, and hinges',
        color: '#475569',
        subcategories: [
          { key: 'he-padlocks', name: 'Padlocks & Door Locks' },
          { key: 'he-nails-screws', name: 'Nails, Screws, Bolts & Hinges' },
        ],
      },
      {
        key: 'he-phone-audio',
        name: 'Phone & Audio Accessories',
        description: 'Chargers, cables, power banks, earphones, and memory cards',
        color: '#6366F1',
        subcategories: [
          { key: 'he-chargers-powerbanks', name: 'Chargers, Cables & Power Banks' },
          { key: 'he-audio-storage', name: 'Earphones, Speakers & Flash Drives' },
          { key: 'he-cases-protectors', name: 'Cases & Screen Protectors' },
        ],
      },
    ],
  },
];

/** Count main categories and subcategories in a template. */
export function getTemplateCounts(template: CategoryTemplate): {
  parents: number;
  subcategories: number;
  total: number;
} {
  const parents = template.categories.length;
  const subcategories = template.categories.reduce(
    (sum, c) => sum + c.subcategories.length,
    0,
  );
  return { parents, subcategories, total: parents + subcategories };
}

/**
 * Build initial checkbox selection for a template against the shop's current
 * categories.
 *
 * - New categories (not yet in shop) default to checked (`true`).
 * - Categories whose name already exists in the shop (case-insensitive) default
 *   to unchecked (`false`) so they are not duplicated, while any missing
 *   subcategories under an active top-level match remain checkable.
 */
export function buildInitialTemplateSelection(
  template: CategoryTemplate,
  existingCategories: ProductCategory[],
): TemplateSelectionState {
  const existingNames = new Set(
    existingCategories.map((c) => c.name.trim().toLowerCase()),
  );

  const selectedParents: Record<string, boolean> = {};
  const selectedSubs: Record<string, boolean> = {};

  for (const cat of template.categories) {
    const parentExists = existingNames.has(cat.name.trim().toLowerCase());
    selectedParents[cat.key] = !parentExists;

    // If the parent exists as a deactivated or child category, its new
    // subcategories cannot attach to it; otherwise missing subcategories can
    // still be imported under the active top-level parent.
    const existingParent = existingCategories.find(
      (c) => c.name.trim().toLowerCase() === cat.name.trim().toLowerCase(),
    );
    const parentCanReceiveChildren =
      !existingParent || (existingParent.is_active && !existingParent.parent_id);

    for (const sub of cat.subcategories) {
      const subExists = existingNames.has(sub.name.trim().toLowerCase());
      selectedSubs[sub.key] = !subExists && parentCanReceiveChildren;
    }
  }

  return { selectedParents, selectedSubs };
}

/**
 * Convert the user's preview selection into a `CategoryBatchInput` ready for
 * `db.addCategoriesFromTemplate(...)`.
 *
 * If a parent is already in the shop (active, top-level) and the owner kept
 * some of its subcategories checked, the parent entry is still included so the
 * batch method can link those new subcategories to the existing parent row
 * without creating a duplicate parent.
 */
export function buildBatchInputFromSelection(
  template: CategoryTemplate,
  selection: TemplateSelectionState,
  existingCategories: ProductCategory[],
): CategoryBatchInput {
  const existingByName = new Map<string, ProductCategory>();
  for (const c of existingCategories) {
    existingByName.set(c.name.trim().toLowerCase(), c);
  }

  const items: CategoryBatchInput['items'] = [];

  for (const cat of template.categories) {
    const existingParent = existingByName.get(cat.name.trim().toLowerCase());
    const parentSelected = Boolean(selection.selectedParents[cat.key]);

    const selectedSubItems = cat.subcategories
      .filter((sub) => {
        if (!selection.selectedSubs[sub.key]) return false;
        return !existingByName.has(sub.name.trim().toLowerCase());
      })
      .map((sub) => ({
        name: sub.name,
        description: sub.description,
        color: cat.color,
      }));

    // Include this parent group if either the parent itself is new & checked,
    // OR the parent already exists (active top-level) and has new checked subs.
    const existingUsableParent =
      existingParent && existingParent.is_active && !existingParent.parent_id;

    if ((parentSelected && !existingParent) || (existingUsableParent && selectedSubItems.length > 0)) {
      items.push({
        name: cat.name,
        description: cat.description,
        color: cat.color,
        subcategories: selectedSubItems,
      });
    }
  }

  return {
    templateName: template.name,
    items,
  };
}
