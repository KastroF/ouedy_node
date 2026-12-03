const Order = require("../models/Order"); 
const User = require("../models/User");
const WebSocket = require('ws');
const Deletedorder = require("../models/Deletedorderr");
const Cash = require("../models/Cash")
const mongoose = require('mongoose');
const ObjectId = mongoose.Types.ObjectId;
const { notifyOrder, notifyOrders, notifyBalances } = require("../realtime");

// Une commande "sending" a été réservée par le téléphone de l'agrégateur : l'USSD est (ou a été) lancé.
// On ne la redonne jamais à la boucle d'envoi, sinon l'agent peut recevoir le montant deux fois.
const ORDER_EXPIRATION_MINUTES = 10;

const BALANCE_FIELDS = { am: "amBalance", mm: "mmBalance", flash: "flashBalance", express: "expressBalance" };
const SERVICE_TYPES = { "Airtel Money": "am", "Moov Money": "mm", "Flash Airtel": "flash", "Express": "express" };

// Ce que l'envoi retire réellement du stock de l'agrégateur : Flash et Express ajoutent la commission (mêmes taux que les codes USSD).
const stockCost = (type, amount) => {
  const value = parseInt(amount) || 0;
  if (type === "flash") return value * 1.05;
  if (type === "express") return value * 1.055;
  return value;
};

// Montant déjà engagé sur le stock de l'agrégateur par des commandes pas encore confirmées.
// Seules les commandes récentes comptent : une commande "order" de plus de 10 minutes sera expirée,
// et une commande restée "sending" (confirmation USSD perdue, SMS non rapproché) a été envoyée ou a échoué
// depuis longtemps — le SMS de solde l'a déjà prise en compte. Sans cette limite, ces commandes bloquées
// s'accumulaient indéfiniment et faisaient refuser des commandes alors que le solde réel suffisait.
const reservedStock = async (aggId, type, statuses, excludeId) => {
  const since = new Date(Date.now() - ORDER_EXPIRATION_MINUTES * 60 * 1000);
  const recent = statuses.map(status => status === "sending"
    ? { status, $or: [{ sendingAt: { $gte: since } }, { sendingAt: { $exists: false }, date: { $gte: since } }] }
    : { status, date: { $gte: since } });
  const filter = { agg_id: aggId, type, $or: recent };
  if (excludeId) filter._id = { $ne: excludeId };
  const orders = await Order.find(filter, { amount: 1, type: 1 });
  return orders.reduce((sum, o) => sum + stockCost(o.type, o.amount), 0);
};

const availableStock = async (agg, type, statuses, excludeId) => {
  const balance = agg ? agg[BALANCE_FIELDS[type]] : undefined;
  if (typeof balance !== "number") return null;
  return balance - await reservedStock(agg._id.toString(), type, statuses, excludeId);
};


exports.validerDepot = async (req, res) => {
 
  try {
    const { agent_id, amount, phone, type, status } = req.body;

    if (!agent_id || !amount || !phone || !type || !status) {
      return res.status(400).json({ message: 'Champs requis manquants.' });
    }

    const fourMinutesAgo = new Date(Date.now() - 4 * 60 * 1000);

    const existingOrder = await Order.findOne({
      agent_id,
      amount,
      phone,
      type,
      status,
      read: false,
      date: { $gte: fourMinutesAgo }
    });

    if (existingOrder) {
      existingOrder.read = true;
      await existingOrder.save();
      notifyOrder(existingOrder);

      return res.status(200).json({
        message: 'Commande mise à jour (read=true)',
        updatedOrder: existingOrder
      });
    
    }else{

        res.status(200).json({status: 1});
    }



    return res.status(201).json({
      message: 'Nouvelle commande créée',
      newOrder
    });

  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Erreur serveur.' });
  }
}


exports.getAgentOrders = async (req, res) => {

    try {

      const orders = await Order.find({agent_id: req.auth.userId, 
        agg_id: { $in: [null, undefined] },
        type: req.body.type}).sort({date: -1}).skip(req.body.startAt).limit(10); 

      res.status(200).json({status: 0, orders, startAt: orders.length === 10 ? parseInt(req.body.startAt) + 10 : null});


    }catch(err){

      console.log(err); 
      res.status(505).json({err});
    }
}

exports.getPendingReturns = async (req, res) => {
  
  let reqq = {}; 
  
  console.log(req.body)
  
  if(req.body.status == "agg"){
      
      reqq = `agg_id: ${req.auth.userId}`
    
  }else{
    
      reqq = `rec_id: ${req.auth.userId}`
  }
  
  console.log(reqq);
  
  let orders;
  
  if(req.body.status === "rec"){
    
    orders = await Order.find({
  status: "return",
  $or: [
    { $and: [{ read: true }, { rest: { $gt: 0 } }] },
    { $or: [{ read: false }, { read: { $exists: false } }, { read: null }] },
  ],
  agent_id: {
    $in: (
      await User.find({ rec_id: req.auth.userId }).select("_id")
    ).map((user) => user._id.toString()), // Conversion des ObjectId en chaînes
  },
});
    
  }else{
  
  if(req.body.web){
    
  orders = await  Order.find({
  status: "return",
  agg_id: req.auth.userId,
  $or: [
    {$and: [{read: true}, {rest: { $gt: 0 }}]}, 
    {$or: [{ read: false }, { read: { $exists: false }}, { read: null } ]}
  ]
  
  
})
    
  }else{
    
    orders = await  Order.find({
  status: "return",
  agg_id: req.auth.userId,
  $or: [
    {$and: [{read: true}, {rest: { $gt: 0 }}]}, 
    {$or: [{ read: false }, { read: { $exists: false }}, { read: null } ]}
  ]
  
  
})
  }
  
}
  
   
  
  let sum = 0
  
  for(let order of orders){
    
    if(order.read == true){
      
        sum += order.rest
    
    }else{
      
      sum += order.amount
    }
      
  }
  
  console.log(sum);
  
   res.status(200).json({ status: 0, sum });
  
  
    }

    exports.getList2 = async (req, res) => {
 
  

      try {
        const userFilter = {};
        if (req.body.status == "rec") {
          userFilter.rec_id = req.auth.userId;
        } else if (req.body.status == "agg") {
          userFilter.agg_id = req.auth.userId;
        }
    
        const limit = 10;
        let skip = req.body.skip || 0;
        let usersWithOrders = [];
        let hasMoreUsers = true;
        
      //  console.log("On demarre avec Skip " + skip);
    
        while (usersWithOrders.length < limit && hasMoreUsers) {
          // Étape 1: Récupérer un lot d'utilisateurs avec pagination et tri
          const users = await User.find(userFilter)
            .sort({ date: 1 })
            .lean();
    
          if (users.length === 0) {
            hasMoreUsers = false;
            break;
          }
    
          // Obtenir les user_id
          const userIds = users.map(user => user._id.toString());
    
          // Étape 2: Agréger les commandes pour ces utilisateurs
          const orders = await Order.aggregate([
            {
              $match: {
                agent_id: { $in: userIds },
                status: { $in: ["partial", "initial"] }
              }
            },
            {
              $group: {
                _id: "$agent_id", // Grouper par utilisateur
                totalAmount: {
                  $sum: {
                    $cond: { if: { $eq: ["$status", "initial"] }, then: "$amount", else: 0 }
                  }
                },
                totalRest: {
                  $sum: {
                    $cond: { if: { $eq: ["$status", "partial"] }, then: "$rest", else: 0 }
                  }
                }
              }
            }
          ]);
    
          // Étape 3: Associer les résultats agrégés aux utilisateurs et filtrer ceux sans commandes
          users.forEach(user => {
            
           // console.log(user);
            
           
            
            const order = orders.find(o => o._id.toString() === user._id.toString());
            const totalSum = order ? order.totalAmount + order.totalRest : 0;
            
             if(user && user.name == "Konate"){
              
                console.log( "l'order dit quoi ?", order);
               console.log(totalSum);
            }
    
            // Ajouter uniquement les utilisateurs avec des commandes valides
            if (totalSum > 0) {
              usersWithOrders.push({ name: user.name, id: user._id, sum: totalSum });
            }
          });
    
          // Ajuster le skip pour le prochain lot uniquement si des utilisateurs valides ont été trouvés
          skip += limit;  
        }
    
        // Limiter les résultats au maximum de 10
        console.log(usersWithOrders.length);
       // usersWithOrders = usersWithOrders.slice(0, limit);
    
        // Calculer le prochain skip à renvoyer
        const nextSkip = usersWithOrders.length >= limit ? skip : null;
    
       // console.log("le skip est " + nextSkip);
    
        res.status(200).json({ status: 0, list: usersWithOrders, skip: nextSkip });
        
      } catch (err) {
        console.log(err);
        res.status(505).json({ err });
      }
    };
    

exports.getList = async (req, res) => {
 
  

  try {
    const userFilter = {};
    if (req.body.status == "rec") {
      userFilter.rec_id = req.auth.userId;
    } else if (req.body.status == "agg") {
      userFilter.agg_id = req.auth.userId;
    }

    const limit = 10;
    let skip = req.body.skip || 0;
    let usersWithOrders = [];
    let hasMoreUsers = true;
    
  //  console.log("On demarre avec Skip " + skip);

    while (usersWithOrders.length < limit && hasMoreUsers) {
      // Étape 1: Récupérer un lot d'utilisateurs avec pagination et tri
      const users = await User.find(userFilter)
        .sort({ date: 1 })
        .skip(skip)
        .limit(limit)
        .lean();

      if (users.length === 0) {
        hasMoreUsers = false;
        break;
      }

      // Obtenir les user_id
      const userIds = users.map(user => user._id.toString());

      // Étape 2: Agréger les commandes pour ces utilisateurs
      const orders = await Order.aggregate([
        {
          $match: {
            agent_id: { $in: userIds },
            status: { $in: ["partial", "initial"] }
          }
        },
        {
          $group: {
            _id: "$agent_id", // Grouper par utilisateur
            totalAmount: {
              $sum: {
                $cond: { if: { $eq: ["$status", "initial"] }, then: "$amount", else: 0 }
              }
            },
            totalRest: {
              $sum: {
                $cond: { if: { $eq: ["$status", "partial"] }, then: "$rest", else: 0 }
              }
            }
          }
        }
      ]);

      // Étape 3: Associer les résultats agrégés aux utilisateurs et filtrer ceux sans commandes
      users.forEach(user => {
        
       // console.log(user);
        
       
        
        const order = orders.find(o => o._id.toString() === user._id.toString());
        const totalSum = order ? order.totalAmount + order.totalRest : 0;
        
         if(user && user.name == "Konate"){
          
            console.log( "l'order dit quoi ?", order);
           console.log(totalSum);
        }

        // Ajouter uniquement les utilisateurs avec des commandes valides
        if (totalSum > 0) {
          usersWithOrders.push({ name: user.name, id: user._id, sum: totalSum });
        }
      });

      // Ajuster le skip pour le prochain lot uniquement si des utilisateurs valides ont été trouvés
      skip += limit;  
    }

    // Limiter les résultats au maximum de 10
    console.log(usersWithOrders.length);
   // usersWithOrders = usersWithOrders.slice(0, limit);

    // Calculer le prochain skip à renvoyer
    const nextSkip = usersWithOrders.length >= limit ? skip : null;

   // console.log("le skip est " + nextSkip);

    res.status(200).json({ status: 0, list: usersWithOrders, skip: nextSkip });
    
  } catch (err) {
    console.log(err);
    res.status(505).json({ err });
  }
};

exports.addAgentOrder = async (req, res) => {
  
    const user =  await User.findOne({_id: req.body._id})
          
      try{

        console.log(req.body);
        
    const order = new Order({
      
      amount: parseInt(req.body.amount),
      phone: req.body.phone,
      type: req.body.type, 
      status: req.body.status,
      agent_id: req.body._id,
      read: true, 
      date: new Date(), 
      trans_id: req.body.trans_id ? req.body.trans_id : `${req.body.phone ?? ""}_${req.body.amount ?? 0}_${req.body.type ?? ""}_${Date.now()}_${Math.floor(Math.random() * 10000)}` 
    });
        
        
        await order.save();
        notifyOrder(order);
        res.status(201).json({status: 0});

      }catch(err){
        
        console.log(err); 
        res.status(505).json({err})
      }
          
          
}

exports.addOrder = async (req, res) => {
  
    
    const user = await User.findOne({_id: req.body._id})
  
    const order = new Order({
      
      amount: parseInt(req.body.amount),
      phone: req.body.phone,
      rec_id: user.rec_id, 
      agg_id: user.agg_id, 
      type: req.body.type, 
      status: req.body.goodPhone ? "order" : "initial", 
      agent_id: req.body._id,
      trans_id: `${req.body.phone ?? ""}_${req.body.amount ?? 0}_${req.body.type ?? ""}_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
      read: false, 
      date: new Date()
        
    }); 
  
  
    order.save().then(() => {

      notifyOrder(order);
      res.status(201).json({status: 0});
        
    }, (err) => {
      
        console.log(err); 
      res.status(505).json({err})
    })
  
}

exports.checkSendSMS = async (req, res) => {
  
console.log("on teste l'envoi", req.body);
  
  let body ; 
  let short; 
    let amount;
  
  if(req.body.type == "am") {
    

      short = {amBalance: parseInt(req.body.balance)}
      amount = parseInt(req.body.amount);
      
  }
  
  if(req.body.type == "mm") {
    

      short = {mmBalance: parseInt(req.body.balance)}
      amount = parseInt(req.body.amount);
  }
  
  if(req.body.type == "flash") {
    
    
      console.log("c'est l'heure de l'envoi", req.body);
      short = {flashBalance: parseInt(req.body.balance)}
      amount = (parseInt(req.body.amount)/10500) * 10000;
  }
  
  if(req.body.type == "express") {

      short = {expressBalance: parseInt(req.body.balance)}
      amount = (parseInt(req.body.amount)/10550) * 10000;
  }
  
  
  if(req.body.type !== "express" && req.body.type !== "flash"){
    
         await User.updateOne({_id: req.auth.userId}, {$set: short});
   
  }
  

 
  
  
  
  // Numéro ou montant illisible dans le SMS : { phone: undefined } est retiré par mongoose et la recherche
  // confirmerait la dernière commande de ce montant, quel que soit l'agent.
  if(typeof req.body.phone !== "string" || !/^\d{9}$/.test(req.body.phone) || !amount){

      return res.status(200).json({status: 1, message: "Numéro ou montant illisible dans le SMS"});
  }

    // Un retour non lu (read: false) n'est pas un envoi : il ne doit pas être confirmé ici.
    Order.findOne({amount, read: false, type: req.body.type, phone: req.body.phone, status: {$ne: "return"}}).sort({date: -1}).limit(1).then((order) => {

      console.log("je vois", order);

      if(order){

        // Le SMS opérateur prouve que l'envoi a eu lieu : une commande restée "sending"
        // (confirmation updateorderr perdue) devient bien une dette de l'agent.
        const update = {read: true};

        if(order.status === "sending" || order.status === "failed"){

            update.status = "initial";
        }

        Order.updateOne({_id: order._id}, {$set: update}).then(() => {

          notifyOrder({...order.toObject(), ...update});
          res.status(200).json({status: 0});
            
        }, (err) => {
      
        console.log(err); 
        res.status(500).json({err})
    })
          
      }else{
        
         res.status(200).json({status: 1});
          
      }
        
    }, (err) => {
      
        console.log(err); 
        res.status(500).json({err})
    })
}



exports.launchOrder = async (req, res) => {
  console.log(req.body);
  try {
    const user = await User.findById(req.auth.userId);
    const agg = await User.findById(user.agg_id);
    const { currentServicee, amount } = req.body;

    const nowHour = new Date().getHours() + 1;
    if (user.time !== 24 && (nowHour < 5 || nowHour > user.time)) {
      return res.status(200).json({
        status: 1,
        message: "Vous ne pouvez plus passer de commande à cette heure"
      });
    }

    // Solde réellement disponible = solde connu - commandes en attente d'envoi ou en cours d'envoi.
    const orderType = SERVICE_TYPES[currentServicee];
    const available = orderType ? await availableStock(agg, orderType, ["order", "sending"]) : null;

    if (available !== null && stockCost(orderType, amount) > available) {
      return res.status(200).json({
        status: 1,
        message: "Le solde de votre agrégateur est insuffisant, contactez-le"
      });
    }

    const result = await Order.aggregate([
      {
        $match: {
          agent_id: req.auth.userId,
          status: { $in: ["partial", "initial", "order", "sending"] }
        }
      },
      {
        $group: {
          _id: null,
          totalAmount: {
            $sum: {
              $cond: [{ $in: ["$status", ["initial", "order", "sending"]] }, "$amount", 0]
            }
          },
          totalRest: {
            $sum: {
              $cond: [{ $eq: ["$status", "partial"] }, "$rest", 0]
            }
          }
        }
      }
    ]);

    const { totalAmount = 0, totalRest = 0 } = result[0] || {};
    const totalInProgress = totalAmount + totalRest;

    if ((parseInt(totalInProgress) + parseInt(amount)) > user.amount) {
      return res.status(200).json({
        status: 1,
        message: `Vous avez dépassé votre quota en commande, vous ne pouvez commander que ${parseInt(user.amount) - parseInt(totalInProgress)}`
      });
    }

    const serviceMap = {
      "Flash Airtel": { phone: user.flashPhone, type: "flash" },
      "Express": { phone: user.expressPhone, type: "express" },
      "Airtel Money": { phone: user.amPhone, type: "am" },
      "Moov Money": { phone: user.mmPhone, type: "mm" }
    };

    const service = serviceMap[currentServicee];
    if (!service) {
      return res.status(400).json({ status: 1, message: "Service non reconnu" });
    }

    const lastOrder = await Order.findOne({
      agent_id: req.auth.userId,
      status: { $ne: "failed" },
      type: service.type,
      phone: service.phone,
      amount: parseInt(amount),
    }).sort({ date: -1 });

    if (lastOrder) {
      const diffMinutes = (Date.now() - new Date(lastOrder.date).getTime()) / (1000 * 60);
      if (diffMinutes <= 10) {
        return res.status(201).json({
          status: 1,
          message: "Commande identique détectée, veuillez réessayer après 10 minutes"
        });
      }
    }

    const newOrder = new Order({
      amount: parseInt(amount),
      phone: service.phone,
      rec_id: user.rec_id,
      agg_id: user.agg_id,
      type: service.type,
      status: "order",
      agent_id: req.auth.userId,
      trans_id: `${service.phone ?? ""}_${amount ?? 0}_${service.type ?? ""}_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
      read: false,
      date: new Date()
    });

    await newOrder.save();
    notifyOrder(newOrder);
    return res.status(201).json({ status: 0 });

  } catch (err) {
    console.error(err);
    return res.status(500).json({ status: 1, message: "Erreur serveur" });
  }
};


exports.minutesTest = (req, res) => {
  
  console.log("c'est la minutes")
  
  Order.findOne({agent_id: req.body._id, type: req.body.type, amount: req.body.amount}).sort({date: -1}).limit(1).then((order) => {
    
    let diffInMinutes = 30;
    let diffInMilliseconds
    
    
    if(order){
      
            const date1 = new Date(order.date); 
            const date2 = new Date(); 
          
            diffInMilliseconds = Math.abs(date2 - date1);
            diffInMinutes = diffInMilliseconds / (1000 * 60);
        
    }else{
      
        order = {}; 
    }
    
    if(diffInMinutes < 10) {
      
      console.log(" C'est 1");
      
        res.status(200).json({status: 1})
      
    
    }else{
      
     
      console.log("C'est 2");
      res.status(200).json({status: 0})
      
    }
    
        
  }, (err) => {
    
      console.log(err); 
    res.status(500).json({err})
  })
  
          
          

          
     
}

exports.webSocketOrder =  (req, res) => {
  
  const changeStream = Order.watch();
  
  const wss = new WebSocket.Server({ port: 8080 });
  const clients = {};
  
    changeStream.on('change', async (change) => {
    if (change.operationType === 'insert') {
      
      const newOrder = change.fullDocument;

      // Obtenir l'ID de l'agg lié au pos
      const aggId = await Order.findOne({_id: newOrder.agent_id}); 
      

      // Envoyer un message via WebSocket à l'agg correspondant
      if (clients[aggId]) {
        clients[aggId].send(JSON.stringify({
          message: 'Nouvelle commande',
          order: newOrder
        }));
      }
    }
  });
  
  

  console.log('Change Stream configuré pour la collection Order');
  
  
  wss.on('connection', (ws, req) => {
  // Assurez-vous de vérifier l'identité et l'authentification des utilisateurs ici

  // Pour cet exemple, nous utilisons l'ID de l'agg comme identifiant
  ws.on('message', (message) => {
    const data = JSON.parse(message);
    const aggId = data.aggId; // ID de l'agg envoyé depuis le client

    // Associer le client WebSocket à l'aggId
    console.log("On regarde de près", data);
    
    clients[aggId] = ws;
  });
});
  
  
}

exports.getOrders = async (req, res) => {
  
  console.log(req.body);
  
    let body ; 
  
    if(req.body.userStatus === "pos"){
      
        body = {agent_id: req.auth.userId, agg_id: { $exists: true }}
    }
  
     if(req.body.userStatus === "rec"){
       
        
        body = {rec_id: req.auth.userId}
    }
  
     if(req.body.userStatus === "agg"){
      
        body = {agg_id: req.auth.userId}
    }
  
    if(req.body.type && req.body.type !== "Tout"){
      
      body = {...body, type: req.body.type}
        
    }
  
  
    if(req.body.readsOnly){
      
            body = {...body, read: !req.body.readsOnly}
  
    }
  
    
   if(req.body.goToOrders){

     body = {...body, status: {$ne: "recovery"}} 
     
   }
  
    if(req.body._id){
      
        body = {...body, agent_id: req.body._id}
    }
  
  let more;
  
    if(req.body.retour){
      
        more = {status: "return" }
   
    }else{
      
        more = {status: {$ne: "return"}}
    }
  
  try{
  
    const resultat = await Order.aggregate([
      {
        $match: {$and: [body, more]} 
      },
      {
        $sort: {date: -1}
      },
      {
        $skip: req.body.startAt
      },
      {
        $limit: 10
      },
      {
        $addFields: {
          agentObjectId: {
            $toObjectId: '$agent_id'
          }
        }
      },
      {
        $lookup: {
          from: 'users',
          localField: 'agentObjectId',
          foreignField: '_id',
          as: 'user_info'
        }
      },
      {
        $unwind: {
          path: '$user_info',
          preserveNullAndEmptyArrays: true // Garde les commandes même sans user
        }
      },
      {
        // Utilisation de $ifNull pour garantir que 'user_info' est au moins un objet vide
        $addFields: {
          user_info: { $ifNull: ['$user_info', {}] }
        }
      },
      {
        $project: {
          _id: 1,
          agent_id: 1,
          user_info: 1, // Inclut user_info (soit l'objet correspondant, soit {})
          order: "$$ROOT"
        }
      }
    ]);
  
        const totals = await Order.aggregate([
      {
        $match: {
          ...body,
          $or: [
            { status: "initial" },
            { status: "partial" }
          ]
        }
      },
      {
        $group: {
          _id: null,
          totalAmount: {
            $sum: {
              $cond: [
                { $eq: ["$status", "initial"] },
                "$amount",
                0
              ]
            }
          },
          totalRest: {
            $sum: {
              $cond: [
                { $eq: ["$status", "partial"] },
                "$rest",
                0
              ]
            }
          }
        }
      }
    ]);
    
    const totals2 = await Order.aggregate([
      {
        $match: {
  
                $or:[
                  {agg_id: req.auth.userId}, 
                  {rec_id: req.auth.userId}, 
                  {agent_id: req.auth.userId}
                ]        
            
             
            
        }
      }, 
      {
        $group: {
          _id: null,
          totalAmount: {
            $sum: {
              $cond: [
                { $eq: ["$status", "initial"] },
                "$amount",
                0
              ]
            }
          },
          totalRest: {
            $sum: {
              $cond: [
                { $eq: ["$status", "partial"] },
                "$rest",
                0
              ]
            }
          }
        }
      }
    ])
    
    // Montant exact que "recoveryall" va recouvrer (AM et Moov uniquement), renvoyé tel quel lors de la validation.
    let recoverable = null;

    if(req.body._id){

      const recoverableOrders = await Order.find({agent_id: req.body._id, status: {$in: ["initial", "partial"]}, type: {$in: ["am", "mm"]}});
      recoverable = recoverableOrders.reduce((sum, order) => sum + (order.status === "initial" ? order.amount : order.rest), 0);
    }

    let totals3 = [];
    
    if(req.body._id){
      

      
       totals3 = await Order.aggregate([
      {
        $match: {
          
          $and: [
            
             {
              
              agent_id: req.body._id
            },
            {
              $and: [
                    {status: "return"}, 
                    {$or: [{read: false}, {$and: [{read: true}, {rest : {$gt: 0} }]}]}
                  ]
            }
          
          ]

        }
      },
      {
        $group: {
          _id: null,
               totalReturn1: {

            $sum: {
              $cond: [
                  { $eq: ["$read", false] }, 
                "$amount",
                0
              ]
            }
          }, 
          totalReturn2: {
            $sum: {
              $cond: [
                { $eq: ["$read", true] },
                "$rest",
                0
              ]
            }
          }
        }
      }
    ]);
        
    }
    

    const recs = await User.find({status: "rec", agg_id: req.auth.userId});
      
      
 
      
    const start = new Date();
    const end = new Date();

    // Définir les heures pour début et fin de jour
    start.setUTCHours(0, 0, 0, 0); // Minuit de date1
    end.setUTCHours(23, 59, 59, 999); // Fin de date2

  console.log(start); 
  console.log(end);
  
  
  let final = [];
  
  for(let rec of recs){
        
        
    const pipeline3 = [
       {
        $match: {
          $and: [
            {'date': { $gte: start, $lte: end }},
            {author_id: rec._id.toString()}
          ]
             
        }
      }, 
      {
      $group: {
          _id: null,
          totalAmount: { $sum: '$amount' }, // Calcule la somme du champ amount
        },
     },
    ]
    
    const pipeline4 = [
  {
    $match: {
      $and: [
        { date: { $gte: start, $lte: end } },
        { "recoveries.author_id": { $eq: rec._id.toString() } },
        { $or: [{ status: "partial" }, { status: "recovery" }] }
      ]
    }
  },
  {
    $group: {
      _id: null,
      totalAmount: {
        $sum: {
          $cond: [
            { $eq: ["$status", "partial"] }, // Condition pour "partial"
            { $subtract: ["$amount", "$rest"] }, // Somme pour "partial"
            "$amount" // Somme pour "recovery"
          ]
        }
      }
    }
  }
];
        
      const  pipeline2 = [
          {
      $match: {
        
        $and: [
          {'recoveries.date': { $gte: start, $lte: end }},
          {status: {$in: ['partial', "recovery"]}},
          {"recoveries.author_id": { $eq: rec._id.toString() }}, 
        ],
        
      }
    },
    {
      $unwind: '$recoveries', // Décompose le tableau recoveries
    },
        {
    $match: {
      "recoveries.author_id": { $eq: rec._id.toString() },
      "recoveries.date": { $gte: start, $lte: end},
    },
  },
  // Ajouter un champ converti pour `recoveries.amount` en tant que nombre
  {
    $addFields: {
      "recoveries.amountNumber": {
                $cond: {
          if: { $isNumber: "$recoveries.amount" },
          then: "$recoveries.amount",
          else: {
            $convert: {
              input: "$recoveries.amount",
              to: "double",
              onError: 0,
              onNull: 0
            }
          }
        }// Conversion en nombre flottant (peut utiliser $toInt pour nombre entier)
      }
    }
  },
    {
      $group: {
          _id: null,
          totalAmount: { $sum: '$recoveries.amountNumber' }, // Calcule la somme du champ amount
        },
    },
    ]

    const cashhh = await Cash.aggregate(pipeline3);
    const amount = await Order.aggregate(pipeline4)
    const last = await Order.aggregate(pipeline2);
    
    const cashhhh = cashhh.length > 0 ? cashhh[0].totalAmount : 0;
    const amountt = amount.length > 0 ? amount[0].totalAmount : 0;
    const lastt = last.length > 0 ? last[0].totalAmount : 0;
    //console.log("on cache", cash);
   // console.log("On amount", amount);
        
    final.push({name: rec.name, sum: lastt, retours: cashhhh})
      
      
  }


    


    const totalAmount = totals.length> 0 ? totals[0].totalAmount : 0;
    const totalRest = totals.length> 0 ? totals[0].totalRest : 0;
    
    const totalAmount2 = totals2.length> 0 ? totals2[0].totalAmount : 0;
    const totalRest2 = totals2.length> 0 ? totals2[0].totalRest : 0;
    const totalReturn1 = totals3.length > 0 ? totals3[0].totalReturn1 : 0;
    const totalReturn2 = totals3.length > 0 ? totals3[0].totalReturn2 : 0;
    
   // console.log(resultat);
    console.log("la une", totalReturn1)
    console.log("la 2", totalReturn2)
    console.log("c'est l'Id", req.body._id)


    res.status(200).json({status: 0, orders: resultat, startAt: resultat.length === 10 ? parseInt(req.body.startAt) + 
                             10 : null, amount: totalAmount + totalRest, amount2:  totalAmount2 + totalRest2, amount3: totalReturn1 +  totalReturn2, recoverable, final}); 
    
    
}catch(e){
  
  console.log(e); 
  res.status(500).json(e)
}

}

exports.recoveryAll = async (req, res) => {
  
  try{

    const userrr = await User.findOne({_id: req.auth.userId})
    
    if(userrr.status === "agg" || userrr.status === "rec"){
    
    const orders = await Order.find({$and: [{$or: [{status: "initial"}, {status: "partial"}]}, {$or: [{type: "am"}, {type: "mm"}]}, 
                                           {agent_id: req.body._id}] }); 

    const total = orders.reduce((sum, order) => sum + (order.status === "initial" ? order.amount : order.rest), 0);

    // Le recouvreur valide le montant qu'il a vu à l'écran. Si l'agent a commandé (ou remboursé)
    // entre-temps, on refuse au lieu de recouvrer une somme qu'il n'a pas réellement encaissée.
    if(req.body.expectedTotal !== undefined && parseInt(req.body.expectedTotal) !== total){

        return res.status(200).json({status: 2, total, message: `La dette a changé : elle est maintenant de ${total.toLocaleString("fr-FR")} Fcfa. Vérifiez le montant avant de valider.`});
    }

    for(let order of orders){
      
    const recovery = {
      
        author_id: req.auth.userId, 
        amount: order.status === "initial" ? order.amount : order.rest, 
        date: new Date()
    }
    
        const previousStatus = order.status;
      
        if(order.recoveries){
          
          order.recoveries.push(recovery)
            
        }else{
          
           order.recoveries = [recovery];  
        }
      
        if(order.status === "partial"){
            
            order.rest = 0;
           
        }
      
         order.status = 'recovery'
      
        // Mise à jour conditionnelle : si un retour a modifié la commande entre-temps, on ne l'écrase pas.
        await Order.updateOne({_id: order._id, status: previousStatus}, {$set: order} ); 
      
    }
    
    notifyOrders(orders);
    res.status(201).json({status: 0});
    
  }else{

    res.status(201).json({status: 505});

  }
    
  }catch(e){
    
      console.log(e); 
      res.status(500).json({e})
  }
    
}

// Délai pendant lequel un recouvrement identique (même commande, même montant, même auteur) est un double clic.
const RECOVERY_DUPLICATE_WINDOW_MS = 30 * 1000;

exports.toRecovery = async (req, res) => {

  try {

    const amount = parseInt(req.body.amount);

    if(!amount || amount <= 0){

        return res.status(200).json({status: 1, message: "Montant invalide"});
    }

    const order = await Order.findOne({_id: req.body._id});

    if(!order || (order.status !== "initial" && order.status !== "partial")){

        return res.status(200).json({status: 1, message: "Cette commande n'a plus de dette à recouvrer"});
    }

    // Double clic : le même recouvrement vient déjà d'être enregistré sur cette commande.
    const since = Date.now() - RECOVERY_DUPLICATE_WINDOW_MS;
    const duplicate = (order.recoveries || []).some(r => !r.return && String(r.author_id) === String(req.auth.userId)
        && parseInt(r.amount) === amount && new Date(r.date).getTime() >= since);

    if(duplicate){

        return res.status(200).json({status: 0, message: "Ce recouvrement vient déjà d'être enregistré"});
    }

    const due = order.status === "initial" ? parseInt(order.amount) : parseInt(order.rest);

    if(amount > due){

        return res.status(200).json({status: 1, message: `Vous ne pouvez pas recouvrer plus que le montant dû (${due} Fcfa)`});
    }

    const rest = due - amount;
    const recovery = {author_id: req.auth.userId, amount, date: new Date()};

    // Mise à jour conditionnelle : un second clic (ou un retour) arrivé entre-temps a changé la commande,
    // la dette n'est alors pas retirée une seconde fois.
    const updated = await Order.findOneAndUpdate(
      {_id: order._id, status: order.status, rest: order.status === "initial" ? order.rest ?? null : order.rest},
      {$set: {status: rest === 0 ? "recovery" : "partial", rest}, $push: {recoveries: recovery}},
      {new: true}
    );

    if(!updated){

        return res.status(200).json({status: 0, message: "Cette commande vient d'être modifiée, veuillez actualiser"});
    }

    notifyOrder(updated);
    res.status(201).json({status: 0});

  }catch(err){

      console.log(err);
      res.status(505).json({err})
  }
}

const markNotSent = async (order, reason) => {
  const updated = await Order.findOneAndUpdate(
    {_id: order._id, status: "order"},
    {$set: {status: "failed", ussdResponse: reason}},
    {new: true}
  );
  notifyOrder(updated);
  return updated;
};

exports.getPendingOrders = async (req, res) => {

  try {

    const aggId = req.auth.userId;
    const expirationLimit = new Date(Date.now() - ORDER_EXPIRATION_MINUTES * 60 * 1000);

    // 1. Commandes trop anciennes (téléphone d'envoi éteint, app fermée...) : jamais envoyées en rafale plus tard.
    const staleOrders = await Order.find({agg_id: aggId, status: "order", date: {$lt: expirationLimit}});

    for(const stale of staleOrders){
        await markNotSent(stale, `Expirée : non envoyée dans les ${ORDER_EXPIRATION_MINUTES} minutes`);
    }

    // 2. La plus ancienne commande en attente d'abord (ordre d'arrivée).
    const candidate = await Order.findOne({agg_id: aggId, status: "order"}).sort({date: 1});

    if(!candidate){

        return res.status(200).json({status: 0});
    }

    // 3. Même agent, même service, même montant déjà envoyé (ou en cours) à moins de 10 minutes : doublon.
    const windowMs = ORDER_EXPIRATION_MINUTES * 60 * 1000;
    const duplicate = await Order.findOne({
      _id: {$ne: candidate._id},
      agent_id: candidate.agent_id,
      type: candidate.type,
      amount: candidate.amount,
      status: {$in: ["sending", "initial", "partial", "recovery"]},
      date: {$gte: new Date(new Date(candidate.date).getTime() - windowMs), $lte: new Date(new Date(candidate.date).getTime() + windowMs)}
    });

    if(duplicate){

        await markNotSent(candidate, "Doublon : le même montant a déjà été envoyé à cet agent il y a moins de 10 minutes");
        return res.status(201).json({status: 0});
    }

    // 4. Solde de l'agrégateur, moins les envois déjà en cours : on ne lance pas un USSD voué à l'échec.
    const agg = await User.findById(aggId);
    const available = await availableStock(agg, candidate.type, ["sending"], candidate._id);

    if(available !== null && stockCost(candidate.type, candidate.amount) > available){

        await markNotSent(candidate, `Solde insuffisant : ${Math.max(0, Math.floor(available)).toLocaleString("fr-FR")} F disponibles`);
        return res.status(201).json({status: 0});
    }

    // 5. Réservation atomique : seul l'appel qui fait passer la commande de "order" à "sending"
    // la reçoit. Un second tick (ou une seconde boucle) qui arrive en même temps reçoit null.
    const order = await Order.findOneAndUpdate(
      {_id: candidate._id, status: "order"},
      {$set: {status: "sending", sendingAt: new Date()}},
      {new: true}
    );

    if(!order){

        return res.status(201).json({status: 0});
    }

    notifyOrder(order);
    res.status(201).json({status: 0, order});

  }catch(err){

      console.log(err); 
      res.status(505).json({err})
  }
}

exports.updateOrderr = async (req, res) => {

  try {

    let order;

    if(req.body.failed){

        // Non composé (pas de SIM, permission...) : la commande peut repartir dans la boucle d'envoi.
        // Composé mais refusé par l'opérateur ("dialed") : "failed", jamais renvoyée automatiquement.
        order = await Order.findOneAndUpdate(
          {_id: req.body._id, status: "sending"},
          {$set: {status: req.body.dialed ? "failed" : "order", ussdResponse: req.body.ussdResponse}},
          {new: true}
        );

    }else{

        order = await Order.findOneAndUpdate(
          {_id: req.body._id, status: {$in: ["sending", "order"]}},
          {$set: {status: "initial", ussdResponse: req.body.ussdResponse}},
          {new: true}
        );

        // L'opérateur a accepté : on retire tout de suite le montant du stock de l'agrégateur,
        // sans attendre le SMS de solde, pour que les commandes suivantes voient un solde juste.
        if(order && order.agg_id && BALANCE_FIELDS[order.type]){

            const field = BALANCE_FIELDS[order.type];
            await User.updateOne({_id: order.agg_id, [field]: {$type: "number"}}, {$inc: {[field]: -Math.round(stockCost(order.type, order.amount))}});
            notifyBalances(order.agg_id).catch(err => console.log(err));
        }
    }

    notifyOrder(order);
    res.status(200).json({status: 0})

  }catch(err){

      console.log(err); 
      res.status(505).json({err})
  }
}


function parseDate(dateString) {
  const [datePart, timePart] = dateString.split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hours, minutes, seconds] = (timePart.split('.')[0] || '00:00:00').split(':').map(Number);

  return new Date(Date.UTC(year, month - 1, day, hours, minutes, seconds));
}


exports.getReports = async (req, res) => {
  
  console.log(req.body.date1); 
  console.log(req.body.date2)
  
  const start = new Date(req.body.date1);
  const end = new Date(req.body.date2);

  // Définir les heures pour début et fin de jour
  start.setUTCHours(0, 0, 0, 0); // Minuit de date1
  end.setUTCHours(23, 59, 59, 999); // Fin de date2
  
  console.log(start);
  console.log(end);
  console.log(req.body)
  let type; 
  
  if(req.body.name == "Airtel Money"){
    
      type = "am"
  }
  
    if(req.body.name == "Moov Money"){
    
      type = "mm"
  }
  
    if(req.body.name == "Express"){
    
      type = "express"
  }
  
    if(req.body.name == "Flash"){
    
      type = "flash"
  }
  
    let pipeline;
    let pipeline2;
    let pipeline4;

  try{

    // Retours : tous les retours (tous services) faits par les points sous la charge
    // de la personne choisie (recouvreur, ou l'agrégateur lui-même pour ses points directs).
    if(req.body.name == "Retour"){

      const points = await User.find({
        status: "pos",
        $or: [
          {rec_id: req.body._id},
          {agg_id: req.body._id, $or: [{rec_id: {$exists: false}}, {rec_id: null}, {rec_id: ""}]},
        ],
      }).select("_id");

      const match = {
        status: "return",
        agent_id: {$in: points.map(p => p._id.toString())},
        date: {$gte: start, $lte: end},
      };

      const startAt = parseInt(req.body.startAt) || 0;

      const [orders, totals, unpaid] = await Promise.all([
        Order.aggregate([
          {$match: match},
          {$sort: {date: -1}},
          {$skip: startAt},
          {$limit: 10},
          {$addFields: {agentObjectId: {$toObjectId: '$agent_id'}}},
          {$lookup: {from: 'users', localField: 'agentObjectId', foreignField: '_id', as: 'user_info'}},
          {$unwind: {path: '$user_info', preserveNullAndEmptyArrays: true}},
        ]),
        Order.aggregate([
          {$match: match},
          {$group: {_id: null, total: {$sum: '$amount'}}},
        ]),
        // Espèces pas encore remises sur ces retours, toutes dates confondues :
        // retour non traité → tout le montant ; retour traité → ce qui reste (rest).
        Order.aggregate([
          {$match: {status: "return", agent_id: match.agent_id}},
          {$group: {_id: null, toPay: {$sum: {$cond: [
            {$eq: ['$read', true]},
            {$cond: [{$gt: ['$rest', 0]}, '$rest', 0]},
            '$amount',
          ]}}}},
        ]),
      ]);

      return res.status(200).json({
        status: 0,
        orders,
        startAt: orders.length === 10 ? startAt + 10 : null,
        amount: totals.length > 0 ? totals[0].total : 0,
        toPay: unpaid.length > 0 ? unpaid[0].toPay : 0,
        cash: 0, amount1: 0, amount2: 0,
      });
    }


    
    if(req.body.read){
      
     pipeline = [
    {
      $match: {
        
        $and: [
          {"recoveries.date": {$gte: start}}, 
          {"recoveries.date": {$lte: end}},
          {type},
          {read: true},
          {status: {$in: ['partial', "recovery"]}},
          {"recoveries.author_id": req.body._id}, 
          
        ],
      
      }
    }, 
    {
      $sort: {date: -1}
    }, 
    {
      $skip: req.body.startAt
    }, 
    {
      $limit: 10
    }, 
          {
        $addFields: {
          agentObjectId: {
            $toObjectId: '$agent_id'
          }
        }
      },
      {
        $lookup: {
          from: 'users',
          localField: 'agentObjectId',
          foreignField: '_id',
          as: 'user_info'
        }
      },
      {
        $unwind: {
          path: '$user_info',
          preserveNullAndEmptyArrays: true // Si vous voulez inclure les commandes sans utilisateur associé
        }
      },
  ];

  pipeline4 = [
    {
      $match: {
        $and: [
          { 'recoveries.date': { $gte: start, $lte: end } },
          { type },
          {read: true},
          { status: { $in: ['partial', 'recovery'] } },
          { 'recoveries.author_id': req.body._id },
        ],
      },
    },
    {
      $unwind: '$recoveries', // Décompose le tableau recoveries
    },
    {
      $match: {
        'recoveries.author_id': req.body._id,
        'recoveries.date': { $gte: start, $lte: end },
      },
    },
    {
      $addFields: {
        'recoveries.amountNumber': {
          $cond: {
            if: { $isNumber: '$recoveries.amount' },
            then: '$recoveries.amount',
            else: {
              $convert: {
                input: '$recoveries.amount',
                to: 'double',
                onError: 0,
                onNull: 0,
              },
            },
          },
        },
      },
    },
    {
      $group: {
        _id: null,
        totalWithReturn: {
          $sum: {
            $cond: [
              { $eq: ['$recoveries.return', true] },
              '$recoveries.amountNumber',
              0,
            ],
          },
        },
        totalWithoutReturn: {
          $sum: {
            $cond: [
              { $or: [
                { $eq: ['$recoveries.return', false] },
                { $not: ['$recoveries.return'] } // Cas où le champ n'existe pas
              ]},
              '$recoveries.amountNumber',
              0,
            ],
          },
        },
      },
    },
  ];
  
    
     pipeline2 = [
          {
      $match: {
        
        $and: [
          {"recoveries.date": { $gte: start, $lte: end }},
          {type},
          {read: true},
          {status: {$in: ['partial', "recovery"]}},
          {"recoveries.author_id": req.body._id}, 
        ],
        
      }
    },
    {
      $unwind: '$recoveries', // Décompose le tableau recoveries
    },
        {
    $match: {
      "recoveries.author_id": req.body._id,
       "recoveries.date": { $gte: start, $lte: end},
    },
  },
  // Ajouter un champ converti pour `recoveries.amount` en tant que nombre
  {
    $addFields: {
      "recoveries.amountNumber": {
        $cond: {
          if: { $isNumber: "$recoveries.amount" },
          then: "$recoveries.amount",
          else: {
            $convert: {
              input: "$recoveries.amount",
              to: "double",
              onError: 0,
              onNull: 0
            }
          }
        } // Conversion en nombre flottant (peut utiliser $toInt pour nombre entier)
      }
    }
  },
    {
      $group: {
          _id: null,
          totalAmount: { $sum: '$recoveries.amountNumber' }, // Calcule la somme du champ amount
        },
    },
    ]

    }else{
      
  
  pipeline = 
    [
    {
      $match: {
        
        $and: [
          {"recoveries.date": {$gte: start}}, 
          {"recoveries.date": {$lte: end}},
          {type},
          {status: {$in: ['partial', "recovery"]}},
          {"recoveries.author_id": req.body._id}, 
        ],
        
      }
    }, 
    {
      $sort: {date: -1}
    }, 
    {
      $skip: req.body.startAt
    }, 
    {
      $limit: 10
    }, 
          {
        $addFields: {
          agentObjectId: {
            $toObjectId: '$agent_id'
          }
        }
      },
      {
        $lookup: {
          from: 'users',
          localField: 'agentObjectId',
          foreignField: '_id',
          as: 'user_info'
        }
      },
      {
        $unwind: {
          path: '$user_info',
          preserveNullAndEmptyArrays: true // Si vous voulez inclure les commandes sans utilisateur associé
        }
      },
  ];
    
     pipeline2 = [
          {
      $match: {
        
        $and: [
          {'recoveries.date': { $gte: start, $lte: end }},
          {type},
          {status: {$in: ['partial', "recovery"]}},
          {"recoveries.author_id": req.body._id}, 
        ],
        
      }
    },
    {
      $unwind: '$recoveries', // Décompose le tableau recoveries
    },
        {
    $match: {
      "recoveries.author_id": req.body._id,
      "recoveries.date": { $gte: start, $lte: end},
    },
  },
  // Ajouter un champ converti pour `recoveries.amount` en tant que nombre
  {
    $addFields: {
      "recoveries.amountNumber": {
                $cond: {
          if: { $isNumber: "$recoveries.amount" },
          then: "$recoveries.amount",
          else: {
            $convert: {
              input: "$recoveries.amount",
              to: "double",
              onError: 0,
              onNull: 0
            }
          }
        }// Conversion en nombre flottant (peut utiliser $toInt pour nombre entier)
      }
    }
  },
    {
      $group: {
          _id: null,
          totalAmount: { $sum: '$recoveries.amountNumber' }, // Calcule la somme du champ amount
        },
    },
    ]

    pipeline4 = [
      {
        $match: {
          $and: [
            { 'recoveries.date': { $gte: start, $lte: end } },
            { type },
            { status: { $in: ['partial', 'recovery'] } },
            { 'recoveries.author_id': req.body._id },
          ],
        },
      },
      {
        $unwind: '$recoveries', // Décompose le tableau recoveries
      },
      {
        $match: {
          'recoveries.author_id': req.body._id,
          'recoveries.date': { $gte: start, $lte: end },
        },
      },
      {
        $addFields: {
          'recoveries.amountNumber': {
            $cond: {
              if: { $isNumber: '$recoveries.amount' },
              then: '$recoveries.amount',
              else: {
                $convert: {
                  input: '$recoveries.amount',
                  to: 'double',
                  onError: 0,
                  onNull: 0,
                },
              },
            },
          },
        },
      },
      {
        $group: {
          _id: null,
          totalWithReturn: {
            $sum: {
              $cond: [
                { $eq: ['$recoveries.return', true] },
                '$recoveries.amountNumber',
                0,
              ],
            },
          },
          totalWithoutReturn: {
            $sum: {
              $cond: [
                { $or: [
                  { $eq: ['$recoveries.return', false] },
                  { $not: ['$recoveries.return'] } // Cas où le champ n'existe pas
                ]},
                '$recoveries.amountNumber',
                0,
              ],
            },
          },
        },
      },
    ];
    
      
        
    }
    
    
    const pipeline3 = [
       {
        $match: {
          $and: [
            {'date': { $gte: start, $lte: end }},
            {author_id: req.body._id}
          ]
             
        }
      }, 
      {
      $group: {
          _id: null,
          totalAmount: { $sum: '$amount' }, // Calcule la somme du champ amount
        },
     },
    ]

    const cash = await Cash.aggregate(pipeline3);
    
    const cashh = cash.length > 0 ? cash[0].totalAmount : 0;
    
    console.log("on cache", cash);
    
    const result = await Order.aggregate(pipeline);
    
    const result2 = await Order.aggregate(pipeline2);
    const result4 = await Order.aggregate(pipeline4);
    
    console.log(result2);
   // console.log(result[0].recoveries);
    
     
    res.status(200).json({orders: result, status: 0, startAt: result.length === 10 ? parseInt(req.body.startAt) + 10 : null, 
                         amount: result2.length > 0 ? result2[0].totalAmount: 0, cash: cashh, 
                         amount1: result4.length > 0 ? result4[0].totalWithoutReturn: 0 , amount2 : result4.length > 0 ? result4[0].totalWithReturn: 0 });
    
    
  }catch(e){
    
      console.log(e); 
    res.status(500).json({e})
  }
  
    
}

exports.deleteOrder = (req, res) => {
  
    Order.findOne({_id: req.body._id}).then(  (order) => {
      
      console.log(order); 
      
      const deletedOrder = new Deletedorder({
          amount: order.amount, 
          agent_id: order.agent_id, 
          agg_id: order.agg_id, 
          type: order.type, 
          phone: order.phone, 
          deleted_date: new Date(), 
          date: order.date, 
          deleter_id: req.auth.userId
      }); 
      
    
      
      deletedOrder.save().then(async () => {
        
        await Order.deleteOne({_id: order._id});
        notifyOrder(order);

        res.status(200).json({status: 0});
          
      }, (err) => {
        
          console.log(err); 
          res.status(505).json({err})
      })
      
      
        
    }, (err) => {
      
        res.status(505).json({err})
    })
}

function testCombinaisons(objects, targetSum) {
    function backtrack(index, currentSum, combination) {
      if (currentSum === targetSum) return combination;
      if (currentSum > targetSum || index >= objects.length) return null;
  
      const current = objects[index];
      const amount = current.rest !== undefined && current.rest < current.amount ? current.rest : current.amount;
  
      const withCurrent = backtrack(index + 1, currentSum + amount, [...combination, current]);
      if (withCurrent) return withCurrent;
  
      return backtrack(index + 1, currentSum, combination);
    }
  
    return backtrack(0, 0, []);
  }
  
  function testCombinaisons2(objects, targetSum) {
    function backtrack(index, currentSum, combination) {
      if (currentSum === targetSum) return combination;
      if (currentSum > targetSum || index >= objects.length) return null;
  
      const current = objects[index];
      const amount = current.rest !== undefined && current.rest > 0 ? current.rest : current.amount;
  
      const withCurrent = backtrack(index + 1, currentSum + amount, [...combination, current]);
      if (withCurrent) return withCurrent;
  
      return backtrack(index + 1, currentSum, combination);
    }
  
    return backtrack(0, 0, []);
  }
  
  function countAmountsToTarget(orders, targetSum) {
    let accumulated = 0;
    const result = [];
  
    for (const o of orders) {
      const order = { ...o.toObject?.() ?? o };
      const amount = order.rest !== undefined ? order.rest : order.amount;
  
      if (accumulated + amount > targetSum) {
        const used = targetSum - accumulated;
        order.rest = amount - used;
        result.push(order);
        accumulated += used;
        break;
      } else {
        accumulated += amount;
        result.push(order);
      }
    }
  
    return accumulated === targetSum ? result : [];
  }
  
  function countAmountsToTarget2(orders, targetSum) {
    let accumulated = 0;
    const result = [];
  
    for (const o of orders) {
      const order = { ...o.toObject?.() ?? o };
      const amount = order.rest !== undefined ? order.rest : order.amount;
  
      if (accumulated + amount > targetSum) {
        const used = targetSum - accumulated;
        order.rest2 = amount - used;
        result.push(order);
        accumulated += used;
        break;
      } else {
        accumulated += amount;
        result.push(order);
      }
    }
  
    return accumulated === targetSum ? result : [];
  }
  
  function findClosestCombination(orders, targetSum) {
    function backtrack(index, currentSum, combination) {
      if (index >= orders.length) {
        return { combination, sum: currentSum };
      }
  
      const current = orders[index];
      const amount = current.rest !== undefined && current.rest > 0 ? current.rest : current.amount;
  
      const include = backtrack(index + 1, currentSum + amount, [...combination, current]);
      const exclude = backtrack(index + 1, currentSum, combination);
  
      if (!include) return exclude;
      if (!exclude) return include;
  
      return include.sum > exclude.sum && include.sum < targetSum ? include : exclude;
    }
  
    const result = backtrack(0, 0, []);
    const rest = targetSum - (result?.sum || 0);
  
    return {
      array: result?.combination || [],
      rest,
    };
  }

exports.manageReturns = async (req, res, next) => {
  
    //console.log(req.body);
  
  console.log("est ce que c'est deux fois ?", req.body);
  
  
  
    try{
      
      let short; 
      let balance; 
      
      if(req.body.type == "am"){
        
          short = {amPhone: req.body.phone, agg_id: req.auth.userId}
          balance = {amBalance: req.body.balance}
          
      }
      
       if(req.body.type == "mm"){
        
          short = {mmPhone: req.body.phone, agg_id: req.auth.userId}
          balance = {mmBalance: req.body.balance}
      }
      
       if(req.body.type == "flash"){
        
          short = {flashPhone: req.body.phone, agg_id: req.auth.userId}
          balance = {flashBalance: req.body.balance}
      }
      
       if(req.body.type == "express"){
        
          short = {expressPhone: req.body.phone, agg_id: req.auth.userId}
          balance = {expressBalance: req.body.balance}
      }
      
      
     const user = await  User.findOne(short); 
      
      console.log("l'utilisateur", user);
      
    
      if(user && user !== null && req.body.balance && req.body.amount && req.body.amount !== req.body.balance){
        
          await User.updateOne({_id: user._id}, {$set: balance}); 
      
      }
      
      
      
      
      
      
      if(user && req.auth.userId !== "671a680fcac48fc7075f1ff2"){
        
       // console.log(user);
        
        const order = await Order.findOne({type: req.body.type, phone: req.body.phone, amount: req.body.amount, status: "return"}).sort({date: - 1}); 
        
            let diffInMinutes = 0;
            let diffInMinutes2 = 0;
            let diffInMilliseconds;
        
        if(order){
          
          console.log("Oui gué c'est fou", order); 
          
            const date1 =  new Date(order.date);  
        
            
            const date2 = new Date(); 
          
            diffInMilliseconds = Math.abs(date2 - date1);
            diffInMinutes = diffInMilliseconds / (1000 * 60);
          
            console.log("les minutes", diffInMinutes);
          
            if(diffInMinutes < 1){
              
              
                 console.log("c'est un doublon");
                 res.status(200).json({status: 5}); 


                
            }else{


                const orders = await Order.find({agent_id: user._id, status: {$in: ["initial", 'partial']}, type: {$in: ["am", "mm"]}}).sort({date: -1}); 
          
                console.log("on met le faya"); 
                
                const initials = orders.filter(item => item.status == "initial"); 
                const partials = orders.filter(item => item.status == "partial");
                
                let finalOrders = [];
                
                if(initials.length > 0 && initials.filter(item => parseInt(item.amount) == parseInt(req.body.amount)).length > 0){
                  
                 
                  
                    const orderr = initials.filter(item => parseInt(item.amount) == parseInt(req.body.amount))[0]; 
                    
                    console.log("C'est le One", orderr);
                  
                          const recovery = {
            
                                      author_id: user.agg_id, 
                                      amount: req.body.amount, 
                                      date: new Date(), 
                                      return: true
      
                                    }
                  
                    await Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", recoveries: [recovery]}}); 
                  
                        const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                            message: `Utilisé en retour complet pour la commande ${orderr.type} de ${req.body.amount} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()} à ${new Date(orderr.date).getHours()}h:${new Date(orderr.date).getHours()}mn`
      
                          });
                  
                  await newOrder.save(); 
                  
                  res.status(201).json({status: 0});
                  
                
                  
                  next();
                    
                
                }else if(initials.length > 0 && testCombinaisons(initials, parseInt(req.body.amount) ) && testCombinaisons(initials, parseInt(req.body.amount) ).length > 0){
                  
                
                  
                  const orderrs = testCombinaisons(initials, parseInt(req.body.amount)); 
                  
                  //console.log(orders); 
                    console.log("c'est par ici", orderrs);
                  
                  for(let orderr of orderrs){
                    
                      const recovery = {
            
                                      author_id: user.agg_id, 
                                      amount: req.body.amount, 
                                      date: new Date(), 
                                      return: true
      
                                    }
                                      
                       await  Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", recoveries: [recovery]}})
                  
                  }
                  
                        const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                           // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                            message: `Utilisé en retour complet pour les commandes : ${orderrs.map(item => {
        const date = new Date(item.date);
        const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
        return `la commande ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
      }).join(', ')}`
                          });
                  
                  await newOrder.save(); 
                  
                 // console.log("On est dans le 2 x 2 ")
                  
                  res.status(201).json({status: 0});
                  
              
                  next();
                    
                }else if(partials.length > 0 && partials.filter(item => parseInt(item.rest) == parseInt(req.body.amount)).length > 0){
                  
                  
                    const orderr = partials.filter(item => parseInt(item.rest) == parseInt(req.body.amount))[0]; 
                    
                   console.log("C'est le One partial", orderr);
                  
                          const recovery = {
            
                                      author_id: user.agg_id, 
                                      amount: orderr.rest, 
                                      date: new Date(), 
                                      return: true
      
                                    }
                          
                      const recoveries = orderr.recoveries; 
                      recoveries.push(recovery);
                  
                    await Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", rest: 0,  recoveries}}); 
                  
                        const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                            message: `Utilisé en retour pour boucler avec ${orderr.rest} Fcfa la commande ${orderr.type} de ${orderr.amount} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()} à ${new Date(orderr.date).getHours()}h:${new Date(orderr.date).getHours()}mn`
      
                          });
                  
                  await newOrder.save(); 
                  
                  res.status(201).json({status: 0});
                    
                
                    next();
                
                }else if(partials.length > 0 && testCombinaisons(partials, parseInt(req.body.amount) ) && testCombinaisons(partials, parseInt(req.body.amount) ).length > 0){
                  
                  //console.log("c'est par ici");
                  
                  
                  const orderrs = testCombinaisons(partials, parseInt(req.body.amount)); 
                  
                //  console.log(orders); 
                     console.log("C'est le two partial", orderrs);
                  
                  for(let orderr of orderrs){
                    
                      const recovery = {
            
                                      author_id: user.agg_id, 
                                      amount: orderr.rest, 
                                      date: new Date(), 
                                      return: true
      
                                    }
                      
                      const recoveries = orderr.recoveries; 
                      recoveries.push(recovery);
                      
                      
                                      
                       await  Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", rest: 0, recoveries}})
                  
                  }
                  
                        const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                           // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                            message: `Utilisé en retour complet pour les restes des commandes : ${orderrs.map(item => {
                              const date = new Date(item.date);
                              const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                              return `Recouvrement du reste de ${item.rest} Fcfa de la commande ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                            }).join(', ')}`
                                                });
      
                                        await newOrder.save(); 
      
                                        //console.log("On est dans le 2 x 2 ")
      
                                        res.status(201).json({status: 0});
      
                                        
                                   
                                        next();
                    
                
                }else if(orders.length > 0 && testCombinaisons2(orders, parseInt(req.body.amount)) && testCombinaisons2(orders, parseInt(req.body.amount)).length > 0){
                  
                  const orderrs = testCombinaisons2(orders, parseInt(req.body.amount)); 
                  
                              for(let orderr of orderrs){
                    
                      const recovery = {
            
                                      author_id: user.agg_id, 
                                      amount: orderr.rest && orderr.rest > 0 ? orderr.rest : orderr.amount, 
                                      date: new Date(), 
                                      return: true
      
                                    }
                      
                      const recoveries = orderr.recoveries ? orderr.recoveries : []; 
                      recoveries.push(recovery);
                      
                      
                                      
                       await  Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", rest: 0, recoveries}})
                  
                  }
                  
                        const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                           // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                            message: `Utilisé en retour complet pour les commandes : ${orderrs.map(item => {
                              const date = new Date(item.date);
                              const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                              return `Recouvrement ${item.rest && item.rest > 0 ? " du reste de "+ item.rest +"Fcfa de " : "de"} la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                            }).join(', ')}`
                                                });
      
                                        await newOrder.save(); 
      
                                        //console.log("On est dans le 2 x 2 ")
      
                                        res.status(201).json({status: 0});
      
                                      
                                        next();
                  
                  
      
                    
                  
                  
                }else if(initials.length > 0 && countAmountsToTarget(initials, parseInt(req.body.amount)) && countAmountsToTarget(initials, parseInt(req.body.amount)).length > 0){
                  
            
                  
                  const orderrs = countAmountsToTarget(initials, parseInt(req.body.amount)); 
                        console.log("c'est la magie", orderrs);
                  
                  for(let orderr of orderrs){
                    
                                      const recovery = {
            
                                      author_id: user.agg_id, 
                                      amount: orderr.rest && orderr.rest > 0 ? parseInt(orderr.amount) - parseInt(orderr.rest) : orderr.amount, 
                                      date: new Date(), 
                                      return: true
      
                                    }
                      
             
                      
                      
                                      
                       await  Order.updateOne({_id: orderr._id}, {$set: {status: orderr.rest && orderr.rest > 0 ? "partial" : "recovery", rest: orderr.rest && orderr.rest > 0 ? orderr.rest : 0, recoveries: [recovery]}})
                  }
                  
                          const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                           // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                            message: `Utilisé en retour pour les commandes : ${orderrs.map(item => {
                              const date = new Date(item.date);
                              const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                              return `Recouvrement ${item.rest && item.rest > 0 ? " partiel de "+  `${(parseInt(item.amount) - parseInt(item.rest))}` + "Fcfa de " : "de"} la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                            }).join(', ')}`
                                                });
                  
                  
                          await newOrder.save();  
                          res.status(201).json({status: 0});
      
                    
                          next();
                  
                  
                }else if(partials.length > 0 && countAmountsToTarget2(partials, parseInt(req.body.amount)) && countAmountsToTarget2(partials, parseInt(req.body.amount)).length > 0){
                  
            
                  const orderrs = countAmountsToTarget2(partials, parseInt(req.body.amount)); 
                        console.log("c'est la seconde magie magie", orderrs);
                  
                  for(let orderr of orderrs){
                    
                                    const recovery = {
            
                                      author_id: user.agg_id, 
                                      amount: orderr.rest2 && orderr.rest2 > 0 ? (parseInt(orderr.rest) - parseInt(orderr.rest2)) : orderr.rest, 
                                      date: new Date(), 
                                      return: true
      
                                    }
                                      
                                const recoveries =  orderr.recoveries; 
                                recoveries.push(recovery);
                      
             
                      
                      
                                      
                       await  Order.updateOne({_id: orderr._id}, {$set: {status: orderr.rest2 && orderr.rest2 > 0 ? "partial" : "recovery", rest: orderr.rest2 && orderr.rest2 > 0 ?  parseInt(orderr.rest2) : 0, recoveries}})
                  }
                  
                          const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                           // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                            message: `Utilisé en retour pour les commandes : ${orderrs.map(item => {
                              const date = new Date(item.date);
                              const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                              return `Recouvrement  ${item.rest2 && item.rest2 > 0 ? "partiel de " + `${(parseInt(item.rest) - parseInt(item.rest2))}` +" Fcfa de " : "de "+ item.rest + "Fcfa pour boucler " }  la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                            }).join(', ')}`
                                                });
                  
                  
                          await newOrder.save();  
                          res.status(201).json({status: 0});
      
           
                  next();
                  
                  
                }else if(orders.length > 0 && countAmountsToTarget2(orders, parseInt(req.body.amount)) && countAmountsToTarget2(orders, parseInt(req.body.amount)).length > 0){
                  
                              const orderrs = countAmountsToTarget2(orders, parseInt(req.body.amount)); 
                              
                              console.log("c'est la troisième magie", orderrs);
                  
                              for(let orderr of orderrs){
                                
                                  const recovery = {
                                      author_id: user.agg_id, 
                                      amount: (orderr.rest && orderr.rest > 0) ? orderr.rest2 && orderr.rest2 > 0 ?  (parseInt(orderr.rest) - parseInt(orderr.rest2)) : orderr.rest : orderr.rest2 && orderr.rest2 > 0 ? (parseInt(orderr.amount) - parseInt(orderr.rest2)) : orderr.amount , 
                                      date: new Date(), 
                                      return: true
                                  }
                                  
                                const recoveries = orderr.rest && orderr.rest > 0 ? orderr.recoveries : [] ; 
                                
                                recoveries.push(recovery);
                                
                                await  Order.updateOne({_id: orderr._id}, {$set: {status: orderr.rest2 && orderr.rest2 > 0 ? "partial" : "recovery", rest: (orderr.rest && orderr.rest > 0) ? orderr.rest2 && orderr.rest2 > 0 ? parseInt(orderr.rest) - parseInt(orderr.rest2) : 0 : orderr.rest2 && orderr.rest2 > 0 ? parseInt(orderr.amount) - parseInt(orderr.rest2) : 0 , recoveries}})
                      
                              }
                  
                          const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                           // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                            message: `Utilisé en retour pour les commandes : ${orderrs.map(item => {
                              const date = new Date(item.date);
                              const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                              return `Recouvrement ${item.rest2 && item.rest2 > 0 ? " partiel de "+ `${item.rest && item.rest > 0 ? (parseInt(item.rest) - parseInt(item.rest2)) : (parseInt(item.amount) - parseInt(item.rest2)) }` +"Fcfa de " : "de"} la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                            }).join(', ')}`
                                                });
                  
                  
                          await newOrder.save();  
                          res.status(201).json({status: 0});
      
             
                  next();
                  
                  
                }else if(orders.length > 0 && findClosestCombination(orders, parseInt(req.body.amount)).array.length > 0){
                  
                 // console.log("c'est le boss")
                  
                  const orderrs = findClosestCombination(orders, parseInt(req.body.amount)).array; 
                  const theAmount = findClosestCombination(orders, parseInt(req.body.amount)).rest; 
                  
                        for(let orderr of orderrs){
                                
                                  const recovery = {
                                      author_id: user.agg_id, 
                                      amount: (orderr.rest && orderr.rest > 0) ?  orderr.rest : orderr.amount, 
                                      date: new Date(), 
                                      return: true
                                  }
                                  
                                const recoveries = orderr.rest && orderr.rest > 0 ? orderr.recoveries : []; 
                                
                                recoveries.push(recovery);
                                
                                await  Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", rest: 0, recoveries}}); 
                          
                      
                              }
                  
                          const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                            rest: parseInt(theAmount),
                           // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                            message: `Utilisé en retour complet pour les commandes : ${orderrs.map(item => {
                              const date = new Date(item.date);
                              const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                              return `Recouvrement ${item.rest && item.rest > 0 ? "de "+ item.rest +  " Fcfa pour boucler " :  "de " } la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                            }).join(', ')}`
                                                });
                  
                  
                          await newOrder.save();  
                          res.status(201).json({status: 0});
                  
                
                        next();
                  
                  
                }else if(initials.length > 0 && initials.filter(item => parseInt(item.amount) > parseInt(req.body.amount)).length > 0){
                  
                    console.log("C'est la folie des initials");
                  
                  const orderr = initials.filter(item => parseInt(item.amount) > parseInt(req.body.amount))[0]; 
                  
                                      const recovery = {
            
                                      author_id: user.agg_id, 
                                      amount: req.body.amount, 
                                      date: new Date(), 
                                      return: true
      
                                    }
                                      
                       await  Order.updateOne({_id: orderr._id}, {$set: {status: "partial", rest: parseInt(orderr.amount) - parseInt(req.body.amount), recoveries: [recovery]}})
                  
                          const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                            message: `Utilisé en retour partiel pour la commande ${orderr.type} de  ${parseInt(orderr.amount)} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
      
                          });
                  
                  await newOrder.save(); 
                  
                  //console.log("On est dans le 2")
                  
                  res.status(201).json({status: 0});
                  
                    
                  next();
                  
                
                }else if(partials.length > 0 && partials.filter(item => parseInt(item.rest) > parseInt(req.body.amount)).length > 0){
                  
                     console.log("C'est le three partial");
                  
                    const orderr = partials.filter(item => parseInt(item.rest) > parseInt(req.body.amount))[0]; 
                  
                                      const recovery = {
            
                                      author_id: user.agg_id, 
                                      amount: req.body.amount, 
                                      date: new Date(), 
                                      return: true
      
                                    }
                                      
                                const recoveries = orderr.recoveries; 
                                recoveries.push(recovery)
                                      
                       await  Order.updateOne({_id: orderr._id}, {$set: {rest: parseInt(orderr.rest) - parseInt(req.body.amount) , recoveries}})
                  
                          const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: true, 
                            date: new Date(), 
                            message: `Utilisé en retour partiel pour la commande ${orderr.type} de ${parseInt(orderr.amount)} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
      
                          });
                  
                  await newOrder.save(); 
                  
                  //console.log("On est dans le 2")
                  
                  res.status(201).json({status: 0});
                  
                  
                  next();
                    
                
                }else{
                  
                       console.log("C'est le sinon partial");
                          const newOrder = new Order({
            
                            amount: parseInt(req.body.amount),
                            phone: req.body.phone,
                            rec_id: user.rec_id, 
                            agg_id: user.agg_id, 
                            type: req.body.type, 
                            status: "return", 
                            agent_id: user._id,
                            read: false, 
                            date: new Date(), 
                          //  message: `Utilisé en retour pour boucler avec ${orderr.rest} Fcfa la commande ${orderr.type} de ${orderr.amount} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()} à ${new Date(orderr.date).getHours()}h:${new Date(orderr.date).getHours()}mn`
      
                          });
                  
                  await newOrder.save(); 
                  
                  res.status(201).json({status: 0});
              
                  next()
                  
                  
                }
                

              
              
            }
          
        }else{


            const orders = await Order.find({agent_id: user._id, status: {$in: ["initial", 'partial']}, type: {$in: ["am", "mm"]}}).sort({date: -1}); 
          
            console.log("on met le faya"); 
            
            const initials = orders.filter(item => item.status == "initial"); 
            const partials = orders.filter(item => item.status == "partial");
            
            let finalOrders = [];
            
            if(initials.length > 0 && initials.filter(item => parseInt(item.amount) == parseInt(req.body.amount)).length > 0){
              
             
              
                const orderr = initials.filter(item => parseInt(item.amount) == parseInt(req.body.amount))[0]; 
                
                console.log("C'est le One", orderr);
              
                      const recovery = {
        
                                  author_id: user.agg_id, 
                                  amount: req.body.amount, 
                                  date: new Date(), 
                                  return: true
  
                                }
              
                await Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", recoveries: [recovery]}}); 
              
                    const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                        message: `Utilisé en retour complet pour la commande ${orderr.type} de ${req.body.amount} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()} à ${new Date(orderr.date).getHours()}h:${new Date(orderr.date).getHours()}mn`
  
                      });
              
              await newOrder.save(); 
              
              res.status(201).json({status: 0});
              
         
              next();
                
            
            }else if(initials.length > 0 && testCombinaisons(initials, parseInt(req.body.amount) ) && testCombinaisons(initials, parseInt(req.body.amount) ).length > 0){
              
            
              
              const orderrs = testCombinaisons(initials, parseInt(req.body.amount)); 
              
              //console.log(orders); 
                console.log("c'est par ici", orderrs);
              
              for(let orderr of orderrs){
                
                  const recovery = {
        
                                  author_id: user.agg_id, 
                                  amount: req.body.amount, 
                                  date: new Date(), 
                                  return: true
  
                                }
                                  
                   await  Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", recoveries: [recovery]}})
              
              }
              
                    const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                       // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                        message: `Utilisé en retour complet pour les commandes : ${orderrs.map(item => {
    const date = new Date(item.date);
    const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
    return `la commande ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
  }).join(', ')}`
                      });
              
              await newOrder.save(); 
              
             // console.log("On est dans le 2 x 2 ")
              
              res.status(201).json({status: 0});
              
           
              next();
                
            }else if(partials.length > 0 && partials.filter(item => parseInt(item.rest) == parseInt(req.body.amount)).length > 0){
              
              
                const orderr = partials.filter(item => parseInt(item.rest) == parseInt(req.body.amount))[0]; 
                
               console.log("C'est le One partial", orderr);
              
                      const recovery = {
        
                                  author_id: user.agg_id, 
                                  amount: orderr.rest, 
                                  date: new Date(), 
                                  return: true
  
                                }
                      
                  const recoveries = orderr.recoveries; 
                  recoveries.push(recovery);
              
                await Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", rest: 0,  recoveries}}); 
              
                    const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                        message: `Utilisé en retour pour boucler avec ${orderr.rest} Fcfa la commande ${orderr.type} de ${orderr.amount} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()} à ${new Date(orderr.date).getHours()}h:${new Date(orderr.date).getHours()}mn`
  
                      });
              
              await newOrder.save(); 
              
              res.status(201).json({status: 0});
                
          
              next();
            
            }else if(partials.length > 0 && testCombinaisons(partials, parseInt(req.body.amount) ) && testCombinaisons(partials, parseInt(req.body.amount) ).length > 0){
              
              //console.log("c'est par ici");
              
              
              const orderrs = testCombinaisons(partials, parseInt(req.body.amount)); 
              
            //  console.log(orders); 
                 console.log("C'est le two partial", orderrs);
              
              for(let orderr of orderrs){
                
                  const recovery = {
        
                                  author_id: user.agg_id, 
                                  amount: orderr.rest, 
                                  date: new Date(), 
                                  return: true
  
                                }
                  
                  const recoveries = orderr.recoveries; 
                  recoveries.push(recovery);
                  
                  
                                  
                   await  Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", rest: 0, recoveries}})
              
              }
              
                    const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                       // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                        message: `Utilisé en retour complet pour les restes des commandes : ${orderrs.map(item => {
                          const date = new Date(item.date);
                          const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                          return `Recouvrement du reste de ${item.rest} Fcfa de la commande ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                        }).join(', ')}`
                                            });
  
                                    await newOrder.save(); 
  
                                    //console.log("On est dans le 2 x 2 ")
  
                                    res.status(201).json({status: 0});
  
                                    
                           
                                    next();
                
            
            }else if(orders.length > 0 && testCombinaisons2(orders, parseInt(req.body.amount)) && testCombinaisons2(orders, parseInt(req.body.amount)).length > 0){
              
              const orderrs = testCombinaisons2(orders, parseInt(req.body.amount)); 
              
                          for(let orderr of orderrs){
                
                  const recovery = {
        
                                  author_id: user.agg_id, 
                                  amount: orderr.rest && orderr.rest > 0 ? orderr.rest : orderr.amount, 
                                  date: new Date(), 
                                  return: true
  
                                }
                  
                  const recoveries = orderr.recoveries ? orderr.recoveries : []; 
                  recoveries.push(recovery);
                  
                  
                                  
                   await  Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", rest: 0, recoveries}})
              
              }
              
                    const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                       // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                        message: `Utilisé en retour complet pour les commandes : ${orderrs.map(item => {
                          const date = new Date(item.date);
                          const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                          return `Recouvrement ${item.rest && item.rest > 0 ? " du reste de "+ item.rest +"Fcfa de " : "de"} la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                        }).join(', ')}`
                                            });
  
                                    await newOrder.save(); 
  
                                    //console.log("On est dans le 2 x 2 ")
  
                                    res.status(201).json({status: 0});
  
                        
                                    next();
              
              
  
                
              
              
            }else if(initials.length > 0 && countAmountsToTarget(initials, parseInt(req.body.amount)) && countAmountsToTarget(initials, parseInt(req.body.amount)).length > 0){
              
        
              
              const orderrs = countAmountsToTarget(initials, parseInt(req.body.amount)); 
                    console.log("c'est la magie", orderrs);
              
              for(let orderr of orderrs){
                
                                  const recovery = {
        
                                  author_id: user.agg_id, 
                                  amount: orderr.rest && orderr.rest > 0 ? parseInt(orderr.amount) - parseInt(orderr.rest) : orderr.amount, 
                                  date: new Date(), 
                                  return: true
  
                                }
                  
         
                  
                  
                                  
                   await  Order.updateOne({_id: orderr._id}, {$set: {status: orderr.rest && orderr.rest > 0 ? "partial" : "recovery", rest: orderr.rest && orderr.rest > 0 ? orderr.rest : 0, recoveries: [recovery]}})
              }
              
                      const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                       // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                        message: `Utilisé en retour pour les commandes : ${orderrs.map(item => {
                          const date = new Date(item.date);
                          const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                          return `Recouvrement ${item.rest && item.rest > 0 ? " partiel de "+  `${(parseInt(item.amount) - parseInt(item.rest))}` + "Fcfa de " : "de"} la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                        }).join(', ')}`
                                            });
              
              
                      await newOrder.save();  
                      res.status(201).json({status: 0});
  
               
                      next();
              
              
            }else if(partials.length > 0 && countAmountsToTarget2(partials, parseInt(req.body.amount)) && countAmountsToTarget2(partials, parseInt(req.body.amount)).length > 0){
              
        
              const orderrs = countAmountsToTarget2(partials, parseInt(req.body.amount)); 
                    console.log("c'est la seconde magie magie", orderrs);
              
              for(let orderr of orderrs){
                
                                const recovery = {
        
                                  author_id: user.agg_id, 
                                  amount: orderr.rest2 && orderr.rest2 > 0 ? (parseInt(orderr.rest) - parseInt(orderr.rest2)) : orderr.rest, 
                                  date: new Date(), 
                                  return: true
  
                                }
                                  
                            const recoveries =  orderr.recoveries; 
                            recoveries.push(recovery);
                  
         
                  
                  
                                  
                   await  Order.updateOne({_id: orderr._id}, {$set: {status: orderr.rest2 && orderr.rest2 > 0 ? "partial" : "recovery", rest: orderr.rest2 && orderr.rest2 > 0 ?  parseInt(orderr.rest2) : 0, recoveries}})
              }
              
                      const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                       // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                        message: `Utilisé en retour pour les commandes : ${orderrs.map(item => {
                          const date = new Date(item.date);
                          const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                          return `Recouvrement  ${item.rest2 && item.rest2 > 0 ? "partiel de " + `${(parseInt(item.rest) - parseInt(item.rest2))}` +" Fcfa de " : "de "+ item.rest + "Fcfa pour boucler " }  la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                        }).join(', ')}`
                                            });
              
              
                      await newOrder.save();  
                      res.status(201).json({status: 0});
  
          
                      next();
              
              
            }else if(orders.length > 0 && countAmountsToTarget2(orders, parseInt(req.body.amount)) && countAmountsToTarget2(orders, parseInt(req.body.amount)).length > 0){
              
                          const orderrs = countAmountsToTarget2(orders, parseInt(req.body.amount)); 
                          
                          console.log("c'est la troisième magie", orderrs);
              
                          for(let orderr of orderrs){
                            
                              const recovery = {
                                  author_id: user.agg_id, 
                                  amount: (orderr.rest && orderr.rest > 0) ? orderr.rest2 && orderr.rest2 > 0 ?  (parseInt(orderr.rest) - parseInt(orderr.rest2)) : orderr.rest : orderr.rest2 && orderr.rest2 > 0 ? (parseInt(orderr.amount) - parseInt(orderr.rest2)) : orderr.amount , 
                                  date: new Date(), 
                                  return: true
                              }
                              
                            const recoveries = orderr.rest && orderr.rest > 0 ? orderr.recoveries : [] ; 
                            
                            recoveries.push(recovery);
                            
                            await  Order.updateOne({_id: orderr._id}, {$set: {status: orderr.rest2 && orderr.rest2 > 0 ? "partial" : "recovery", rest: (orderr.rest && orderr.rest > 0) ? orderr.rest2 && orderr.rest2 > 0 ? parseInt(orderr.rest) - parseInt(orderr.rest2) : 0 : orderr.rest2 && orderr.rest2 > 0 ? parseInt(orderr.amount) - parseInt(orderr.rest2) : 0 , recoveries}})
                  
                          }
              
                      const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                       // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                        message: `Utilisé en retour pour les commandes : ${orderrs.map(item => {
                          const date = new Date(item.date);
                          const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                          return `Recouvrement ${item.rest2 && item.rest2 > 0 ? " partiel de "+ `${item.rest && item.rest > 0 ? (parseInt(item.rest) - parseInt(item.rest2)) : (parseInt(item.amount) - parseInt(item.rest2)) }` +"Fcfa de " : "de"} la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                        }).join(', ')}`
                                            });
              
              
                      await newOrder.save();  
                      res.status(201).json({status: 0});
  
            
                      next();
              
              
            }else if(orders.length > 0 && findClosestCombination(orders, parseInt(req.body.amount)).array.length > 0){
              
             // console.log("c'est le boss")
              
              const orderrs = findClosestCombination(orders, parseInt(req.body.amount)).array; 
              const theAmount = findClosestCombination(orders, parseInt(req.body.amount)).rest; 
              
                    for(let orderr of orderrs){
                            
                              const recovery = {
                                  author_id: user.agg_id, 
                                  amount: (orderr.rest && orderr.rest > 0) ?  orderr.rest : orderr.amount, 
                                  date: new Date(), 
                                  return: true
                              }
                              
                            const recoveries = orderr.rest && orderr.rest > 0 ? orderr.recoveries : []; 
                            
                            recoveries.push(recovery);
                            
                            await  Order.updateOne({_id: orderr._id}, {$set: {status: "recovery", rest: 0, recoveries}}); 
                      
                  
                          }
              
                      const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                        rest: parseInt(theAmount),
                       // message: `Utilisé en retour partiel pour les commandes  de ${req.body.amount} Fcfa de ${user.name} du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
                        message: `Utilisé en retour complet pour les commandes : ${orderrs.map(item => {
                          const date = new Date(item.date);
                          const formattedDate = `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} à ${date.getHours()}h:${date.getMinutes()}mn`;
                          return `Recouvrement ${item.rest && item.rest > 0 ? "de "+ item.rest +  " Fcfa pour boucler " :  "de " } la commande  ${item.type} de ${item.amount} FCFA du  ${formattedDate}`;
                        }).join(', ')}`
                                            });
              
              
                      await newOrder.save();  
                      res.status(201).json({status: 0});
              
               
                      next();
              
              
            }else if(initials.length > 0 && initials.filter(item => parseInt(item.amount) > parseInt(req.body.amount)).length > 0){
              
                console.log("C'est la folie des initials");
              
              const orderr = initials.filter(item => parseInt(item.amount) > parseInt(req.body.amount))[0]; 
              
                                  const recovery = {
        
                                  author_id: user.agg_id, 
                                  amount: req.body.amount, 
                                  date: new Date(), 
                                  return: true
  
                                }
                                  
                   await  Order.updateOne({_id: orderr._id}, {$set: {status: "partial", rest: parseInt(orderr.amount) - parseInt(req.body.amount), recoveries: [recovery]}})
              
                      const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                        message: `Utilisé en retour partiel pour la commande ${orderr.type} de  ${parseInt(orderr.amount)} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
  
                      });
              
              await newOrder.save(); 
              
              //console.log("On est dans le 2")
              
              res.status(201).json({status: 0});
              
             
              next();
              
            
            }else if(partials.length > 0 && partials.filter(item => parseInt(item.rest) > parseInt(req.body.amount)).length > 0){
              
                 console.log("C'est le three partial");
              
                const orderr = partials.filter(item => parseInt(item.rest) > parseInt(req.body.amount))[0]; 
              
                                  const recovery = {
        
                                  author_id: user.agg_id, 
                                  amount: req.body.amount, 
                                  date: new Date(), 
                                  return: true
  
                                }
                                  
                            const recoveries = orderr.recoveries; 
                            recoveries.push(recovery)
                                  
                   await  Order.updateOne({_id: orderr._id}, {$set: {rest: parseInt(orderr.rest) - parseInt(req.body.amount) , recoveries}})
              
                      const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: true, 
                        date: new Date(), 
                        message: `Utilisé en retour partiel pour la commande ${orderr.type} de ${parseInt(orderr.amount)} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()}`
  
                      });
              
              await newOrder.save(); 
              
              //console.log("On est dans le 2")
              
              res.status(201).json({status: 0});
              
         
              next();
                
            
            }else{
              
                   console.log("C'est le sinon partial");
                      const newOrder = new Order({
        
                        amount: parseInt(req.body.amount),
                        phone: req.body.phone,
                        rec_id: user.rec_id, 
                        agg_id: user.agg_id, 
                        type: req.body.type, 
                        status: "return", 
                        agent_id: user._id,
                        read: false, 
                        date: new Date(), 
                      //  message: `Utilisé en retour pour boucler avec ${orderr.rest} Fcfa la commande ${orderr.type} de ${orderr.amount} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()} à ${new Date(orderr.date).getHours()}h:${new Date(orderr.date).getHours()}mn`
  
                      });
              
              await newOrder.save(); 
              
              res.status(201).json({status: 0});
       
              next();
              
              
            }
            
          
          
            
        }       
          

        
      }else{
        
           const newOrder = new Order({
      
                      amount: parseInt(req.body.amount),
                      phone: req.body.phone,
                      type: req.body.type, 
                      status: "return", 
                      read: true, 
                      date: new Date(), 
                    //  message: `Utilisé en retour pour boucler avec ${orderr.rest} Fcfa la commande ${orderr.type} de ${orderr.amount} Fcfa du ${new Date(orderr.date).getDate()}/${new Date(orderr.date).getMonth() + 1}/${new Date(orderr.date).getFullYear()} à ${new Date(orderr.date).getHours()}h:${new Date(orderr.date).getHours()}mn`

                    });
            
            await newOrder.save(); 
        
          res.status(200).json({status: 5}); 
  
          next();
      }
      
      
      
    }catch(e){
      
        console.log(e); 
        res.status(505).json({e})
    }
  

          
  
}
exports.manageReturns2 = async (req, res) => {
  try {
    const { phone, type, amount, balance: newBalance, trans_id } = req.body;
    const userId = req.auth.userId;
    const parsedAmount = parseInt(amount);

    const shortTypes = {
      am: ["amPhone", "amBalance"],
      mm: ["mmPhone", "mmBalance"],
      flash: ["flashPhone", "flashBalance"],
      express: ["expressPhone", "expressBalance"]
    };

    const [phoneKey, balanceKey] = shortTypes[type] || [];
    const short = { [phoneKey]: phone, agg_id: userId };
    const balance = { [balanceKey]: newBalance };

    // Sans référence, findOne({ trans_id: undefined }) renverrait n'importe quelle commande.
    if (!trans_id) {
      return res.status(200).json({ status: 1, message: "Référence de transaction absente du SMS" });
    }

    const existingOrder = await Order.findOne({ trans_id });
    if (existingOrder) {
      return res.status(200).json({ status: 0, message: "Retour déjà enregistré" });
    }

    // Numéro illisible dans le SMS : on ne cherche pas d'agent, sinon { amPhone: null } (ou undefined, retiré par
    // mongoose) renverrait le premier agent sans numéro ou le premier agent de l'agrégateur, qui recevrait le retour.
    const validPhone = typeof phone === "string" && /^\d{9}$/.test(phone);
    const user = validPhone && phoneKey ? await User.findOne(short) : null;

    const recoveryObj = amt => ({
      author_id: user?.agg_id,
      amount: amt,
      date: new Date(),
      return: true,
    });

    const formatMessage = (orders, label) => {
      return `Utilisé en retour pour ${label} : ` + orders.map(item => {
        const d = new Date(item.date);
        return `${item.type} de ${item.amount} FCFA du ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()} à ${d.getHours()}h:${d.getMinutes()}mn`;
      }).join(", ");
    };

    const updateOrders = async (targets, updateFn) => {
      for (const o of targets) {
        await Order.updateOne({ _id: o._id }, updateFn(o));
      }
    };

    const saveReturnOrder = async (usedOrders = [], message = "", rest = 0) => {
      const returnOrder = await Order.create({
        amount: parsedAmount,
        phone,
        rec_id: user?.rec_id ?? null,
        agg_id: user?.agg_id ?? userId,
        type,
        trans_id,
        status: "return",
        agent_id: user?._id ?? null,
        read: usedOrders.length > 0,
        date: new Date(),
        rest,
        message,
      });
      notifyOrder(returnOrder);
    };

    if (!user) {
      try {
        await saveReturnOrder([], "", parsedAmount);
        return res.status(201).json({ status: 4 });
      } catch (err) {
        if (err.code === 11000) {
          return res.status(200).json({ status: 0, message: "Retour déjà enregistré (fallback)" });
        }
        throw err;
      }
    }

    if (newBalance && parsedAmount !== newBalance) {
      await User.updateOne({ _id: userId }, { $set: balance });
    }

    const orders = await Order.find({
      agent_id: user._id,
      status: { $in: ["initial", "partial"] },
      type: { $in: Object.keys(shortTypes) },
    }).sort({ date: -1 });

    const initials = orders.filter(o => o.status === "initial");
    const partials = orders.filter(o => o.status === "partial");

    const matchHandlers = [
      {
        matcher: () => initials.find(o => o.amount === parsedAmount),
        updater: (o) => ({ $set: { status: "recovery", recoveries: [recoveryObj(parsedAmount)] } }),
        label: "la commande",
        usedAmount: parsedAmount
      },
      {
        matcher: () => testCombinaisons(initials, parsedAmount),
        updater: (o) => ({ $set: { status: "recovery", recoveries: [recoveryObj(o.amount)] } }),
        label: "les commandes",
        usedAmount: parsedAmount
      },
      {
        matcher: () => partials.find(o => o.rest === parsedAmount),
        updater: (o) => {
          const recoveries = o.recoveries || [];
          recoveries.push(recoveryObj(o.rest));
          return { $set: { status: "recovery", rest: 0, recoveries } };
        },
        label: "le reste de la commande",
        usedAmount: parsedAmount
      },
      {
        matcher: () => testCombinaisons2(orders, parsedAmount),
        updater: (o) => {
          const recoveries = o.recoveries || [];
          recoveries.push(recoveryObj(o.rest > 0 ? o.rest : o.amount));
          return { $set: { status: "recovery", rest: 0, recoveries } };
        },
        label: "les commandes",
        usedAmount: parsedAmount
      },
      {
        matcher: () => countAmountsToTarget(initials, parsedAmount),
        updater: (o) => {
          const partial = o.rest && o.rest > 0;
          const recoveries = [recoveryObj(partial ? o.amount - o.rest : o.amount)];
          return { $set: { status: partial ? "partial" : "recovery", rest: partial ? o.rest : 0, recoveries } };
        },
        label: "les commandes",
        usedAmount: parsedAmount
      },
      {
        matcher: () => countAmountsToTarget2(partials, parsedAmount),
        updater: (o) => {
          const partial = o.rest2 && o.rest2 > 0;
          const recoveries = o.recoveries || [];
          recoveries.push(recoveryObj(partial ? o.rest - o.rest2 : o.rest));
          return { $set: { status: partial ? "partial" : "recovery", rest: partial ? o.rest2 : 0, recoveries } };
        },
        label: "les restes des commandes",
        usedAmount: parsedAmount
      },
      {
        matcher: () => findClosestCombination(orders, parsedAmount)?.array || [],
        updater: (o) => {
          const recoveries = o.recoveries || [];
          recoveries.push(recoveryObj(o.rest > 0 ? o.rest : o.amount));
          return { $set: { status: "recovery", rest: 0, recoveries } };
        },
        label: "les commandes approximatives",
        usedAmount: () => parsedAmount - (findClosestCombination(orders, parsedAmount)?.rest || 0),
        restHandler: () => findClosestCombination(orders, parsedAmount)?.rest || 0
      }
    ];

    for (const handler of matchHandlers) {
      const matched = handler.matcher();
      if (matched?.length || matched?._id) {
        const list = Array.isArray(matched) ? matched : [matched];
        const used = typeof handler.usedAmount === "function" ? handler.usedAmount() : handler.usedAmount;
        const rest = parsedAmount - used;
        try {
          await saveReturnOrder(list, formatMessage(list, handler.label), rest);
          await updateOrders(list, handler.updater);
          notifyOrders(list);
          return res.status(201).json({ status: 0 });
        } catch (err) {
          if (err.code === 11000) {
            return res.status(200).json({ status: 0, message: "Retour déjà enregistré (conflit)" });
          }
          throw err;
        }
      }
    }

    // Aucun match — fallback final
    try {
      await saveReturnOrder([], "", parsedAmount);
      return res.status(201).json({ status: 0 });
    } catch (err) {
      if (err.code === 11000) {
        return res.status(200).json({ status: 0, message: "Retour déjà enregistré (final fallback)" });
      }
      throw err;
    }

  } catch (e) {
    console.error(e);
    return res.status(505).json({ error: e.message });
  }
};

