import React, { useState } from 'react'
import { CheckCircle2, Swords } from 'lucide-react'

const SELLAUTH_SHOP_ID = "282070";
const SELLAUTH_SHOP_URL = "https://pavo-service.mysellauth.com";
const DISCORD_LINK = "https://discord.gg/EyWNhQQSkX";

const PRODUCTS = [
  {
    key: "merge_drop",
    badge: "BLOCKSPIN",
    title: "Money Merge Drop",
    productId: 996486,
    image: "product_box.png",
    desc: "Direct Blockspin Money Merge Drop. After payment, open a ticket in Discord with your account details and we will drop the money on your account.",
    perks: [
      "Direct Money Drop on Your Blockspin Account",
      "Fast & Manual Delivery by Our Team",
      "100% Confidential Account Handling",
      "Dedicated Discord Ticket Support"
    ],
    tiers: [
      { id: "drop_1m", name: "1M Money Drop", price: 2.50, variantId: 2094929 },
      { id: "drop_5m", name: "5M Money Drop", price: 7.50, variantId: 2094930 },
      { id: "drop_10m", name: "10M Money Drop", price: 15.00, variantId: 2094931 },
      { id: "drop_20m", name: "20M Money Drop", price: 35.00, variantId: 2094932 },
      { id: "drop_30m", name: "30M Money Drop", price: 50.00, variantId: 2094933 },
      { id: "drop_40m", name: "40M Money Drop", price: 60.00, variantId: 2094934 },
      { id: "drop_50m", name: "50M Money Drop", price: 75.00, variantId: 2094935 }
    ]
  },
  {
    key: "pavos_hub",
    badge: "PVP SCRIPT",
    title: "PvP Script - Pavos Hub",
    productId: 996852,
    image: "pavos_hub.jpg",
    desc: "Premium Blockspin PvP Script by Pavos Hub featuring ESP, Aimbot, Triggerbot, Chams, and smooth high-FPS performance.",
    perks: [
      "ESP, Aimbot, Triggerbot & Wall Chams",
      "Clean & Undetected High-FPS Menu",
      "Instant Key Delivery via Discord / SellAuth",
      "24/7 Support & Regular Updates"
    ],
    tiers: [
      { id: "hub_1d", name: "1 Day Key", price: 1.00, variantId: 2098751 },
      { id: "hub_30d", name: "30 Days Key", price: 6.00, variantId: 2098752 },
      { id: "hub_life", name: "Lifetime Key", price: 17.99, variantId: 2098753 }
    ]
  }
];

function Store({ cart, setCart, setCartOpen, triggerToast }) {
  const [selectedTiers, setSelectedTiers] = useState({
    merge_drop: PRODUCTS[0].tiers[0],
    pavos_hub: PRODUCTS[1].tiers[0]
  });

  const handleSelectTier = (productKey, tier) => {
    setSelectedTiers(prev => ({ ...prev, [productKey]: tier }));
  };

  const handleAddToCart = (prod, tier) => {
    const item = {
      id: tier.id,
      name: `${prod.title} - ${tier.name}`,
      price: tier.price,
      productId: prod.productId,
      variantId: tier.variantId,
      image: prod.image,
      desc: prod.desc
    };

    if (cart.some(c => c.id === item.id)) {
      triggerToast("Cart Notice", `${item.name} is already in your cart.`, "info");
      setCartOpen(true);
      return;
    }

    const updated = [...cart, { ...item, qty: 1 }];
    setCart(updated);
    localStorage.setItem("pt_cart", JSON.stringify(updated));
    triggerToast("Added to Cart", `${item.name} added to cart successfully.`, "success");
    setCartOpen(true);
  };

  return (
    <div className="py-20 relative z-10">
      <div className="absolute top-[20%] left-[20%] w-[500px] h-[500px] bg-brand-blue/5 rounded-full blur-[140px] pointer-events-none" />
      
      <div className="max-w-7xl mx-auto px-6">
        <div className="text-center max-w-2xl mx-auto mb-16 flex flex-col items-center gap-4">
          <span className="font-display font-bold text-xs tracking-widest text-brand-blue uppercase">STORE</span>
          <h2 className="font-display font-black text-4xl tracking-tight">Pavo Service Store</h2>
          <p className="text-brand-textMuted text-base">Choose your package below. Pay via PayPal, Crypto, or trade Blockspin Weapons on our Discord.</p>
        </div>

        <div className="flex flex-col gap-16 max-w-5xl mx-auto">
          {PRODUCTS.map((prod) => {
            const activeTier = selectedTiers[prod.key];
            return (
              <div key={prod.key} className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center bg-brand-card/40 border border-brand-border/70 p-6 sm:p-10 rounded-3xl backdrop-blur-md">
                <div className="lg:col-span-5 flex justify-center">
                  <div className="relative group w-full max-w-[340px]">
                    <div className="w-full aspect-[4/5] bg-brand-card border border-brand-border rounded-3xl overflow-hidden shadow-2xl transition-transform duration-500 group-hover:scale-[1.02]">
                      <img src={prod.image} alt={prod.title} className="w-full h-full object-cover" />
                    </div>
                    <div className="absolute -bottom-8 left-[10%] w-[80%] h-10 bg-brand-blue/20 rounded-full blur-xl filter -z-10 group-hover:bg-brand-blue/30 transition-colors" />
                  </div>
                </div>

                <div className="lg:col-span-7 text-left">
                  <div className="flex flex-col gap-5">
                    <div>
                      <span className="bg-brand-blue text-white text-[10px] font-bold px-2.5 py-1 rounded-md tracking-wider font-display uppercase shadow-md shadow-brand-blue/35 inline-block mb-3">{prod.badge}</span>
                      <h3 className="font-display font-extrabold text-2xl sm:text-3xl text-white">{prod.title}</h3>
                      <p className="text-brand-textMuted text-sm leading-relaxed mt-2">{prod.desc}</p>
                    </div>

                    {/* Tier Selector */}
                    <div className="flex flex-col gap-2.5">
                      <span className="text-xs font-bold tracking-wider text-brand-textMuted uppercase font-display">Select Option</span>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                        {prod.tiers.map((tier) => {
                          const active = activeTier.id === tier.id;
                          return (
                            <button
                              key={tier.id}
                              type="button"
                              onClick={() => handleSelectTier(prod.key, tier)}
                              className={`p-3 rounded-xl border text-left transition-all duration-200 flex flex-col gap-0.5 focus:outline-none ${
                                active
                                  ? 'border-brand-blue bg-brand-blue/15 shadow-md shadow-brand-blue/15'
                                  : 'border-brand-border bg-white/2 hover:border-white/20 hover:bg-white/5'
                              }`}
                            >
                              <span className={`font-display font-bold text-xs ${active ? 'text-white' : 'text-white/90'}`}>{tier.name}</span>
                              <span className="font-display font-black text-sm text-brand-blue">${tier.price.toFixed(2)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-baseline gap-1 py-2 border-y border-brand-border/40 my-1">
                      <span className="text-xl font-bold font-display text-white">$</span>
                      <span className="text-4xl sm:text-5xl font-black font-display text-white">{activeTier.price.toFixed(2)}</span>
                      <span className="text-xs font-semibold text-brand-textMuted uppercase ml-2">USD</span>
                    </div>

                    <ul className="flex flex-col gap-2.5 text-sm">
                      {prod.perks.map((perk, idx) => (
                        <li key={idx} className="flex items-center gap-3">
                          <CheckCircle2 className="w-4 h-4 text-brand-green flex-shrink-0" />
                          <span>{perk}</span>
                        </li>
                      ))}
                    </ul>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <button
                        type="button"
                        data-sellauth-shop={SELLAUTH_SHOP_ID}
                        data-sellauth-shop-url={SELLAUTH_SHOP_URL}
                        data-sellauth-cart={JSON.stringify([{ productId: prod.productId, variantId: activeTier.variantId, quantity: 1 }])}
                        className="bg-brand-blue hover:bg-brand-blueHover text-white font-semibold py-4 rounded-xl transition-all duration-300 shadow-md hover:shadow-brand-blue/30 scale-btn font-display tracking-wide text-center"
                      >
                        Buy Now
                      </button>
                      <button type="button" onClick={() => handleAddToCart(prod, activeTier)} className="bg-white/5 hover:bg-white/10 border border-brand-border hover:border-white/20 text-white font-semibold py-4 rounded-xl transition-all duration-300 font-display tracking-wide text-center">Add to Cart</button>
                    </div>

                    <a
                      href={DISCORD_LINK}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full bg-[#5865F2]/15 hover:bg-[#5865F2]/25 border border-[#5865F2]/40 text-white font-semibold py-3.5 px-4 rounded-xl transition-all duration-200 font-display text-xs sm:text-sm tracking-wide text-center flex items-center justify-center gap-2.5"
                    >
                      <Swords className="w-4 h-4 text-[#7984ff]" />
                      <span>Pay with Blockspin Weapons (Open Discord Ticket)</span>
                    </a>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default Store
