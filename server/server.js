require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const multer = require('multer');
const { GridFSBucket } = require('mongodb');
const crypto = require('crypto');
const path = require('path');
const cookieParser = require('cookie-parser');
const fs = require('fs');

const app = express();

app.use(cors({
  origin: process.env.CLIENT_URL || 'http://localhost:3000',
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json());
app.use(cookieParser());

const mongoURI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/talent-hub';
const conn = mongoose.createConnection(mongoURI, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 45000,
});

let gfs;
conn.once('open', () => {
  gfs = new GridFSBucket(conn.db, { bucketName: 'uploads' });
  console.log('MongoDB  Connected');
});

mongoose.connect(mongoURI);

const UserSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, trim: true, minlength: 3, maxlength: 20 },
  displayName: { type: String, trim: true, maxlength: 50 },
  email: { type: String, required: true, unique: true, trim: true, lowercase: true },
  password: { type: String, required: true, minlength: 6 },
  avatar: { type: String, default: '' },
  bio: { type: String, maxlength: 200, default: '' },
  joinedAt: { type: Date, default: Date.now },
  bookmarks: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Post' }],
  followers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  following: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }]
}, { timestamps: true });

const PostSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 100 },
  content: { type: String, trim: true, maxlength: 5000 },
  mediaUrl: { type: String },
  mediaType: { type: String, enum: ['image', 'file', 'text'], default: 'text' },
  author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  tags: [{ type: String, trim: true, lowercase: true }],
  upvotes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  comments: [{
    text: { type: String, required: true, trim: true, maxlength: 1000 },
    author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdAt: { type: Date, default: Date.now }
  }],
  createdAt: { type: Date, default: Date.now }
});

const User = mongoose.model('User', UserSchema);
const Post = mongoose.model('Post', PostSchema);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    console.log('Multer processing file:', file);
    const imageTypes = /jpeg|jpg|png|gif/;
    const documentTypes = /pdf|doc|docx|xls|xlsx|ppt|pptx|txt/;
    
    const extname = path.extname(file.originalname).toLowerCase();
    const isImage = imageTypes.test(extname) && imageTypes.test(file.mimetype);
    const isDocument = documentTypes.test(extname);
    
    if (isImage || isDocument) {
      console.log('File accepted');
      return cb(null, true);
    }
    console.log('File rejected - not a supported file type');
    cb(new Error('Only images and documents are allowed'));
  }
});


const verifyToken = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'No token provided' });
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.userId = decoded.id;
    next();
  } catch {
    return res.status(401).json({ message: 'Invalid token' });
  }
};

app.post('/api/signup', async (req, res) => {
  try {
    const { username, email, password } = req.body;
    if (!username || !email || !password) {
      return res.status(400).json({ message: 'All fields are required' });
    }

    const existingUser = await User.findOne({ $or: [{ email }, { username }] });
    if (existingUser) {
      return res.status(400).json({ 
        message: existingUser.email === email ? 'Email already in use' : 'Username already taken' 
      });
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    const user = new User({ username, email, password: hashedPassword });
    await user.save();
    
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({ 
      token, 
      user: { 
        id: user._id, 
        username: user.username, 
        email: user.email, 
        avatar: user.avatar, 
        bio: user.bio 
      } 
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error during registration' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({ 
      token, 
      user: { 
        id: user._id, 
        username: user.username, 
        email: user.email, 
        avatar: user.avatar, 
        bio: user.bio 
      } 
    });
  } catch {
    res.status(500).json({ message: 'Server error during login' });
  }
});

app.get('/api/user', verifyToken, async (req, res) => {
  try {
    console.log('Fetching user data for ID:', req.userId);
    const user = await User.findById(req.userId).select('-password');
    if (!user) {
      console.log('User not found');
      return res.status(404).json({ message: 'User not found' });
    }
    res.json(user);
  } catch {
    res.status(500).json({ message: 'Server error fetching user data' });
  }
});

app.get('/api/users/:username', verifyToken, async (req, res) => {
  try {
    console.log('Fetching user profile for username:', req.params.username);
    const user = await User.findOne({ username: req.params.username }).select('-password');
    if (!user) {
      console.log('User not found');
      return res.status(404).json({ message: 'User not found' });
    }
    
    const posts = await Post.find({ author: user._id });
    console.log('Found', posts.length, 'posts for user');
    
    let totalLikes = 0;
    posts.forEach(post => {
      if (post.upvotes && Array.isArray(post.upvotes)) {
        totalLikes += post.upvotes.length;
      }
    });
    
    console.log('Total likes:', totalLikes);
    
    const userData = user.toObject();
    userData.posts = posts.length;
    userData.totalLikes = totalLikes;
    
    console.log('Sending user profile data:', userData);
    res.json(userData);
  } catch (error) {
    console.error('Error fetching user profile:', error);
    res.status(500).json({ message: 'Server error fetching user profile' });
  }
});

app.get('/api/users/:username/posts', verifyToken, async (req, res) => {
  try {
    console.log('Fetching user profile for username:', req.params.username);
    const user = await User.findOne({ username: req.params.username });
    if (!user) {
      console.log('User not found');
      return res.status(404).json({ message: 'User not found' });
    }
    
    const posts = await Post.find({ author: user._id })
      .populate('author', 'username avatar')
      .populate('comments.author', 'username avatar')
      .sort({ createdAt: -1 });
    
    console.log('Found', posts.length, 'posts for user');
    
    let totalLikes = 0;
    posts.forEach(post => {
      if (post.upvotes && Array.isArray(post.upvotes)) {
        totalLikes += post.upvotes.length;
      }
    });
    
    res.json({
      posts,
      stats: {
        totalPosts: posts.length,
        totalLikes: totalLikes
      }
    });
  } catch (error) {
    console.error('Error fetching user posts:', error);
    res.status(500).json({ message: 'Server error fetching user posts' });
  }
});

app.put('/api/users/me', verifyToken, upload.single('avatar'), async (req, res) => {
  try {
    const { bio, displayName, removeAvatar } = req.body;
    const updateData = { bio };
    
    if (displayName) {
      updateData.displayName = displayName;
    }
    
    const currentUser = await User.findById(req.userId);
    
    if (removeAvatar === 'true' && currentUser.avatar) {
      try {
        const files = await gfs.find({ filename: currentUser.avatar }).toArray();
        if (files.length > 0) {
          await gfs.delete(files[0]._id);
        }
      } catch (error) {
        console.error('Error deleting old avatar:', error);
      }
      updateData.avatar = '';
    } else if (req.file) {
      if (currentUser.avatar) {
        try {
          const files = await gfs.find({ filename: currentUser.avatar }).toArray();
          if (files.length > 0) {
            await gfs.delete(files[0]._id);
          }
        } catch (error) {
          console.error('Error deleting old avatar:', error);
        }
      }
      
      const filename = req.file.originalname;
      const uploadStream = gfs.openUploadStream(filename, {
        contentType: req.file.mimetype
      });
      uploadStream.end(req.file.buffer);
      updateData.avatar = filename;
    }
    
    const user = await User.findByIdAndUpdate(
      req.userId, 
      updateData, 
      { new: true }
    ).select('-password');
    
    console.log('Sending updated user profile data:', user);
    res.json(user);
  } catch (error) {
    console.error('Update Profile Error:', error);
    res.status(500).json({ message: 'Error updating profile' });
  }
});

app.get('/api/media/:filename', async (req, res) => {
  try {
    const downloadStream = gfs.openDownloadStreamByName(req.params.filename);
    downloadStream.on('error', () => res.status(404).send('File not found'));
    downloadStream.pipe(res);
  } catch (error) {
    console.error('Fetch Media Error:', error);
    res.status(500).send('Error fetching media');
  }
});

app.post('/api/posts', verifyToken, upload.single('media'), async (req, res) => {
  try {
    const { title, content, tags, mediaType } = req.body;
    if (!title) return res.status(400).json({ message: 'Title is required' });
    
    let postMediaType = mediaType || 'text';
    let mediaUrl = '';
    
    if (req.file) {
      const filename = req.file.originalname;
      const uploadStream = gfs.openUploadStream(filename, {
        contentType: req.file.mimetype
      });
      uploadStream.end(req.file.buffer);
      mediaUrl = filename;
      
      if (!mediaType) {
        if (req.file.mimetype.startsWith('image/')) {
          postMediaType = 'image';
        } else {
          postMediaType = 'file';
        }
      }
    }
    
    const post = new Post({
      title,
      content,
      mediaUrl,
      mediaType: postMediaType,
      author: req.userId,
      tags: tags ? tags.split(',').map(tag => tag.trim().toLowerCase()) : []
    });
    
    await post.save();
    
    const populatedPost = await Post.findById(post._id)
      .populate('author', 'username avatar')
      .populate('comments.author', 'username avatar');
    
    res.status(201).json(populatedPost);
  } catch (error) {
    console.error('Post Error:', error);
    res.status(500).json({ message: 'Error creating post' });
  }
});

app.get('/api/posts', async (req, res) => {
  try {
    console.log('Fetching posts with query:', req.query);
    
    const { page = 1, limit = 50, tag, sort = 'newest', userId } = req.query;
    const skip = (page - 1) * limit;
    
    let query = {};
    if (tag) query.tags = tag.toLowerCase();
    if (userId) query.author = userId;
    let sortOption = { createdAt: -1 }; 
    if (sort === 'oldest') {
      sortOption = { createdAt: 1 };
    }
  
    
    console.log('Query:', query, 'Sort:', sort);
    
    let posts = [];
    let total = 0;
    

    if (sort === 'trending' || sort === 'top') {
      const matchStage = { $match: query };
      const skipStage = { $skip: skip };
      const limitStage = { $limit: parseInt(limit) };
      
    
      const addFieldsStage = { 
        $addFields: { 
          upvotesCount: { $size: { $ifNull: ["$upvotes", []] } },
          commentsCount: { $size: { $ifNull: ["$comments", []] } }
        } 
      };
      
    
      const sortStage = sort === 'trending' 
        ? { $sort: { upvotesCount: -1, createdAt: -1 } }
        : { $sort: { commentsCount: -1, createdAt: -1 } };
      
      console.log('Executing aggregation with stages:', {
        matchStage,
        addFieldsStage,
        sortStage,
        skipStage,
        limitStage
      });
    
      const aggregatedPosts = await Post.aggregate([
        matchStage,
        addFieldsStage,
        sortStage,
        skipStage,
        limitStage
      ]);
      
      console.log(`Aggregation returned ${aggregatedPosts.length} posts`);
      

      if (aggregatedPosts.length > 0) {
     
        const authorIds = aggregatedPosts.map(post => post.author);

        const commentAuthorIds = [];
        aggregatedPosts.forEach(post => {
          if (post.comments && post.comments.length > 0) {
            post.comments.forEach(comment => {
              if (comment.author) commentAuthorIds.push(comment.author);
            });
          }
        });
  
        const authors = await User.find(
          { _id: { $in: [...authorIds, ...commentAuthorIds] } },
          'username avatar'
        );
 
        const authorsMap = {};
        authors.forEach(author => {
          authorsMap[author._id.toString()] = {
            _id: author._id,
            username: author.username,
            avatar: author.avatar
          };
        });

        posts = aggregatedPosts.map(post => {
          const postObj = { ...post };

          if (post.author) {
            const authorId = post.author.toString();
            if (authorsMap[authorId]) {
              postObj.author = authorsMap[authorId];
            }
          }

          if (post.comments && post.comments.length > 0) {
            postObj.comments = post.comments.map(comment => {
              const commentObj = { ...comment };
              if (comment.author) {
                const commentAuthorId = comment.author.toString();
                if (authorsMap[commentAuthorId]) {
                  commentObj.author = authorsMap[commentAuthorId];
                }
              }
              return commentObj;
            });
          }
          
          return postObj;
        });
        
 
        total = await Post.countDocuments(query);
      }
    } else {

      posts = await Post.find(query)
        .populate('author', 'username avatar')
        .populate('comments.author', 'username avatar')
        .sort(sortOption)
        .skip(skip)
        .limit(parseInt(limit));
      
      total = await Post.countDocuments(query);
    }
    
    console.log('Found', posts.length, 'posts');
    
    res.json({ 
      posts, 
      total, 
      pages: Math.ceil(total / limit), 
      currentPage: parseInt(page) 
    });
  } catch {
    res.status(500).json({ message: 'Server error fetching posts' });
  }
});

function getDateFilter(timeRange) {
  const now = new Date();
  if (timeRange === 'day') return new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (timeRange === 'week') return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  if (timeRange === 'month') return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  return new Date(0);
}

app.get('/api/posts/trending', async (req, res) => {
  try {
    const { timeRange = 'week', limit = 10 } = req.query;
    const dateFilter = getDateFilter(timeRange);
    
    const posts = await Post.find({ createdAt: { $gte: dateFilter } })
      .populate('author', 'username avatar')
      .populate('comments.author', 'username avatar')
      .sort({ upvotes: -1, createdAt: -1 })
      .limit(parseInt(limit));
    
    res.json({ posts });
  } catch {
    res.status(500).json({ message: 'Server error fetching trending posts' });
  }
});

app.get('/api/posts/top', async (req, res) => {
  try {
    const { timeRange = 'week', limit = 10 } = req.query;
    const dateFilter = getDateFilter(timeRange);
    
    const posts = await Post.find({ createdAt: { $gte: dateFilter } })
      .populate('author', 'username avatar')
      .populate('comments.author', 'username avatar')
      .sort({ 'comments.length': -1, createdAt: -1 })
      .limit(parseInt(limit));
    
    res.json({ posts });
  } catch {
    res.status(500).json({ message: 'Server error fetching top posts' });
  }
});

app.get('/api/posts/:id', async (req, res) => {
  try {
    const post = await Post.findById(req.params.id)
      .populate('author', 'username avatar')
      .populate('comments.author', 'username avatar');
    
    if (!post) return res.status(404).json({ message: 'Post not found' });
    res.json(post);
  } catch {
    res.status(500).json({ message: 'Server error fetching post' });
  }
});

app.post('/api/posts/:id/upvote', verifyToken, async (req, res) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ message: 'Post not found' });
    
    const alreadyUpvoted = post.upvotes.includes(req.userId);
    let updatedPost;
    
    if (alreadyUpvoted) {
      updatedPost = await Post.findByIdAndUpdate(
        req.params.id,
        { $pull: { upvotes: req.userId } },
        { new: true }
      );
    } else {
      updatedPost = await Post.findByIdAndUpdate(
        req.params.id,
        { $addToSet: { upvotes: req.userId } },
        { new: true }
      );
    }
    
    await updatedPost.populate('author', 'username avatar');
    res.json({
      _id: updatedPost._id,
      upvotes: updatedPost.upvotes.length,
      userVote: updatedPost.upvotes.includes(req.userId) ? 1 : 0,
      userId: req.userId
    });
  } catch (error) {
    console.error('Upvote Error:', error);
    res.status(500).json({ message: 'Server error upvoting post' });
  }
});

app.post('/api/posts/:id/comments', verifyToken, async (req, res) => {
  try {
    const { text } = req.body;
    if (!text || text.trim() === '') {
      return res.status(400).json({ message: 'Comment text is required' });
    }
    
    const post = await Post.findByIdAndUpdate(
      req.params.id,
      { $push: { comments: { text: text.trim(), author: req.userId } } },
      { new: true }
    ).populate('comments.author', 'username avatar');
    
    if (!post) return res.status(404).json({ message: 'Post not found' });
    res.json(post.comments);
  } catch {
    res.status(500).json({ message: 'Server error adding comment' });
  }
});

app.post('/api/posts/:id/bookmark', verifyToken, async (req, res) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.userId,
      { $addToSet: { bookmarks: req.params.id } },
      { new: true }
    );
    
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    res.json({ 
      bookmarked: true,
      userId: req.userId,
      postId: req.params.id
    });
  } catch (error) {
    console.error('Bookmark Error:', error);
    res.status(500).json({ message: 'Server error bookmarking post' });
  }
});

app.post('/api/posts/:id/unbookmark', verifyToken, async (req, res) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.userId,
      { $pull: { bookmarks: req.params.id } },
      { new: true }
    );
    
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    res.json({ 
      bookmarked: false,
      userId: req.userId,
      postId: req.params.id
    });
  } catch (error) {
    console.error('Unbookmark Error:', error);
    res.status(500).json({ message: 'Server error unbookmarking post' });
  }
});

app.get('/api/users/me/bookmarks', verifyToken, async (req, res) => {
  try {
    // Get the current user with populated bookmarks
    const user = await User.findById(req.userId)
      .populate({
        path: 'bookmarks',
        populate: {
          path: 'author',
          select: 'username avatar displayName'
        }
      });

    res.json(user.bookmarks || []);
  } catch (error) {
    console.error('Fetch Bookmarks Error:', error);
    res.status(500).json({ message: 'Server error fetching bookmarks' });
  }
});

app.put('/api/posts/:id', verifyToken, async (req, res) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) {
      return res.status(404).json({ message: 'Post not found' });
    }

    if (post.author.toString() !== req.userId) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const updatedPost = await Post.findByIdAndUpdate(
      req.params.id,
      { $set: req.body },
      { new: true }
    );

    res.json(updatedPost);
  } catch (error) {
    console.error('Error updating post:', error);
    res.status(500).json({ message: 'Error updating post' });
  }
});

app.delete('/api/posts/:id', verifyToken, async (req, res) => {
  try {
    console.log('Delete request received for post:', req.params.id);
    console.log('User ID from token:', req.userId);
    
    const post = await Post.findById(req.params.id);
    if (!post) {
      console.log('Post not found');
      return res.status(404).json({ message: 'Post not found' });
    }

    console.log('Post author:', post.author.toString());
    console.log('Request user ID:', req.userId);
    
    if (post.author.toString() !== req.userId) {
      console.log('Unauthorized delete attempt');
      return res.status(403).json({ message: 'Not authorized' });
    }

    if (post.mediaUrl) {
      const mediaPath = path.join(__dirname, 'uploads', post.mediaUrl);
      if (fs.existsSync(mediaPath)) {
        fs.unlinkSync(mediaPath);
      }
    }

    await post.deleteOne();
    console.log('Post deleted successfully');
    res.json({ message: 'Post deleted successfully' });
  } catch (error) {
    console.error('Error deleting post:', error);
    res.status(500).json({ message: 'Error deleting post' });
  }
});

app.get('/api/posts/search', async (req, res) => {
  try {
    const { tags, page = 1, limit = 20 } = req.query;
    
    if (!tags) {
      return res.json({ posts: [], total: 0, pages: 0 });
    }

    const searchTags = tags.split(',').map(tag => tag.trim().toLowerCase());

    const tagRegexes = searchTags.map(tag => new RegExp(tag, 'i'));

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [posts, total] = await Promise.all([
      Post.find({
        tags: { $in: tagRegexes }
      })
      .populate('author', 'username avatar')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit)),
      
      Post.countDocuments({
        tags: { $in: tagRegexes }
      })
    ]);

    const totalPages = Math.ceil(total / parseInt(limit));

    console.log(`Search for tags "${searchTags.join(', ')}": Found ${total} posts`);
    
    res.json({
      posts,
      total,
      pages: totalPages,
      currentPage: parseInt(page)
    });
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ message: 'Error searching posts' });
  }
});

app.get('/api/tags', async (req, res) => {
  try {

    const posts = await Post.find({}, 'tags');

    const allTags = new Set();
    posts.forEach(post => {
      if (Array.isArray(post.tags)) {
        post.tags.forEach(tag => allTags.add(tag.toLowerCase()));
      }
    });

    const uniqueTags = Array.from(allTags).sort();
    
    res.json(uniqueTags);
  } catch (error) {
    console.error('Error fetching tags:', error);
    res.status(500).json({ message: 'Error fetching tags' });
  }
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ message: 'File upload error: ' + err.message });
  }
  if (err.name === 'ValidationError') {
    return res.status(400).json({ message: err.message });
  }
  console.error('Server Error:', err);
  res.status(500).json({ message: err.message || 'Something went wrong' });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));