import pandas as pd, numpy as np
from sklearn.model_selection import train_test_split, cross_val_score
from sklearn.pipeline import Pipeline
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.compose import ColumnTransformer
from sklearn.preprocessing import OneHotEncoder
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, precision_recall_fscore_support, classification_report, confusion_matrix
from features import StructuralFeatureExtractor
D=pd.read_csv('training_data.csv')
D['conflict_text']=D.left_code.fillna('')+'\n'+D.right_code.fillna('')
X=D[['conflict_text','conflict_category','left_line_count','right_line_count','token_overlap']]
y=D.resolution_strategy
prep=ColumnTransformer([('word',TfidfVectorizer(max_features=3000,ngram_range=(1,2),sublinear_tf=True),'conflict_text'),('char',TfidfVectorizer(max_features=2000,ngram_range=(3,5),analyzer='char_wb',sublinear_tf=True),'conflict_text'),('cat',OneHotEncoder(handle_unknown='ignore'),['conflict_category']),('num',StructuralFeatureExtractor(['left_line_count','right_line_count','token_overlap']),['left_line_count','right_line_count','token_overlap'])])
models={'Majority':None,'LogisticRegression':LogisticRegression(max_iter=2000,class_weight='balanced',random_state=42),'RandomForest':RandomForestClassifier(n_estimators=300,min_samples_leaf=2,class_weight='balanced',random_state=42,n_jobs=-1)}
Xtr,Xte,ytr,yte=train_test_split(X,y,test_size=.2,random_state=42,stratify=y)
for name,clf in models.items():
 if clf is None:
  pred=np.repeat(ytr.value_counts().idxmax(),len(yte))
  print('\n',name,'test accuracy',accuracy_score(yte,pred),'macroF1',precision_recall_fscore_support(yte,pred,average='macro',zero_division=0)[2])
  continue
 m=Pipeline([('features',prep),('classifier',clf)])
 m.fit(Xtr,ytr); pred=m.predict(Xte)
 print('\n',name,'test accuracy',accuracy_score(yte,pred),'macroF1',precision_recall_fscore_support(yte,pred,average='macro',zero_division=0)[2],'weightedF1',precision_recall_fscore_support(yte,pred,average='weighted',zero_division=0)[2])
 print(classification_report(yte,pred,zero_division=0));print('confusion',confusion_matrix(yte,pred,labels=m.classes_).tolist(),'labels',list(m.classes_))
 print('5fold',cross_val_score(m,X,y,cv=5,scoring='accuracy').round(3).tolist())
